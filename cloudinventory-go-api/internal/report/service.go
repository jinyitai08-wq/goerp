package report

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"cloud.google.com/go/firestore"
	"cloudinventory-go-api/internal/middleware"
	"golang.org/x/sync/errgroup"
)

type cachedDailyReport struct {
	version   int64
	expiresAt time.Time
	payload   map[string]interface{}
}

// ReportService 利用 Goroutines (errgroup) 平行聚合銷貨單、異動流水與庫存主檔，並提供預計算日報表快取，絕不阻塞 POS 結帳
type ReportService struct {
	fsClient   *firestore.Client
	dailyCache sync.Map
}

func NewReportService(fsClient *firestore.Client) *ReportService {
	return &ReportService{
		fsClient: fsClient,
	}
}

// HandleDailyReport 處理 GET /api/v1/reports/daily?storeId=...&date=YYYY-MM-DD
func (s *ReportService) HandleDailyReport(w http.ResponseWriter, r *http.Request) {
	storeID, ok := resolveAuthorizedReportStore(w, r)
	if !ok {
		return
	}

	targetDate := strings.TrimSpace(r.URL.Query().Get("date"))
	if targetDate == "" {
		loc, _ := time.LoadLocation("Asia/Taipei")
		if loc == nil {
			loc = time.FixedZone("CST", 8*3600)
		}
		targetDate = time.Now().In(loc).Format("2006-01-02")
	}

	if s.fsClient == nil {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"ok": true, "engine": "go-core-v1", "storeId": storeID, "date": targetDate,
			"totalSalesCount": 0, "grossRevenue": 0, "prizeRedemptionTotal": 0, "netCashTotal": 0,
		})
		return
	}

	// 先輕量查詢版本號命中預計算日報表快取
	currentVer := s.readCurrentSyncVersion(r.Context())
	cacheKey := fmt.Sprintf("daily::%s::%s", storeID, targetDate)
	if cached, found := s.dailyCache.Load(cacheKey); found {
		entry := cached.(cachedDailyReport)
		if entry.version == currentVer && time.Now().Before(entry.expiresAt) {
			w.Header().Set("X-Cache-Status", "HIT")
			writeJSON(w, http.StatusOK, entry.payload)
			return
		}
	}

	// Goroutines 平行讀取 sales、products、shift_handovers 三大集合並聚合統計
	var (
		salesList    []map[string]interface{}
		productsList []map[string]interface{}
		shiftsList   []map[string]interface{}
	)

	g, ctx := errgroup.WithContext(r.Context())
	g.Go(func() error {
		var err error
		salesList, err = s.readMirrorSlice(ctx, "scratch_sales_v1")
		return err
	})
	g.Go(func() error {
		var err error
		productsList, err = s.readMirrorSlice(ctx, "scratch_products_v1")
		return err
	})
	g.Go(func() error {
		var err error
		shiftsList, err = s.readMirrorSlice(ctx, "scratch_shift_handovers_v1")
		return err
	})

	if err := g.Wait(); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"ok": false, "errorCode": "REPORT_QUERY_FAILED", "error": "平行查詢報表資料失敗",
		})
		return
	}

	var (
		salesCount       int
		voidedCount      int
		grossRevenue     int
		prizeRedemption  int
		byStoreRevenue   = map[string]int{}
		byDenomTickets   = map[int]int{}
	)

	for _, sale := range salesList {
		st, _ := sale["storeId"].(string)
		if storeID != "ALL" && st != storeID {
			continue
		}
		saleDate := extractDatePrefix(sale, "saleDate", "timestamp", "createdAt")
		if saleDate != "" && saleDate != targetDate {
			continue
		}
		status, _ := sale["status"].(string)
		if strings.EqualFold(status, "voided") {
			voidedCount++
			continue
		}
		salesCount++
		amt := toInt(sale["totalAmount"])
		prize := toInt(sale["prizeRedemptionAmount"])
		grossRevenue += amt
		prizeRedemption += prize
		byStoreRevenue[st] += amt

		if items, ok := sale["items"].([]interface{}); ok {
			for _, rawIt := range items {
				if it, ok := rawIt.(map[string]interface{}); ok {
					denom := toInt(it["denomination"])
					qty := toInt(it["qty"])
					if denom > 0 && qty > 0 {
						byDenomTickets[denom] += qty
					}
				}
			}
		}
	}

	shiftCount := 0
	for _, sh := range shiftsList {
		st, _ := sh["storeId"].(string)
		if storeID != "ALL" && st != storeID {
			continue
		}
		shDate := extractDatePrefix(sh, "shiftDate", "handoverTime", "createdAt")
		if shDate == targetDate {
			shiftCount++
		}
	}

	payload := map[string]interface{}{
		"ok":                   true,
		"engine":               "go-core-v1",
		"precomputed":          true,
		"version":              currentVer,
		"storeId":              storeID,
		"date":                 targetDate,
		"totalSalesCount":      salesCount,
		"voidedSalesCount":     voidedCount,
		"grossRevenue":         grossRevenue,
		"prizeRedemptionTotal": prizeRedemption,
		"netCashTotal":         grossRevenue - prizeRedemption,
		"byStoreRevenue":       byStoreRevenue,
		"byDenominationQty":    byDenomTickets,
		"activeProductCount":   len(productsList),
		"shiftHandoverCount":   shiftCount,
	}

	s.dailyCache.Store(cacheKey, cachedDailyReport{
		version:   currentVer,
		expiresAt: time.Now().Add(30 * time.Second),
		payload:   payload,
	})
	w.Header().Set("X-Cache-Status", "MISS")
	writeJSON(w, http.StatusOK, payload)
}

// HandleReconciliationReport 處理 GET /api/v1/reports/reconciliation?storeId=...（庫存對帳與進銷調撥平行彙總）
func (s *ReportService) HandleReconciliationReport(w http.ResponseWriter, r *http.Request) {
	storeID, ok := resolveAuthorizedReportStore(w, r)
	if !ok {
		return
	}

	if s.fsClient == nil {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"ok": true, "engine": "go-core-v1", "storeId": storeID, "rows": []interface{}{},
		})
		return
	}

	var (
		productsList []map[string]interface{}
		invTxsList   []map[string]interface{}
	)
	g, ctx := errgroup.WithContext(r.Context())
	g.Go(func() error {
		var err error
		productsList, err = s.readMirrorSlice(ctx, "scratch_products_v1")
		return err
	})
	g.Go(func() error {
		var err error
		invTxsList, err = s.readMirrorSlice(ctx, "scratch_inventory_tx_v1")
		return err
	})
	if err := g.Wait(); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"ok": false, "errorCode": "RECONCILIATION_QUERY_FAILED", "error": "平行彙總庫存對帳資料失敗",
		})
		return
	}

	type movementAgg struct {
		InboundBooks  int `json:"inboundBooks"`
		SaleTickets   int `json:"saleTickets"`
		TransferBooks int `json:"transferBooks"`
	}
	byProd := make(map[string]*movementAgg, len(productsList))
	for _, tx := range invTxsList {
		st, _ := tx["storeId"].(string)
		if storeID != "ALL" && st != storeID {
			continue
		}
		pid, _ := tx["productId"].(string)
		if pid == "" {
			continue
		}
		agg := byProd[pid]
		if agg == nil {
			agg = &movementAgg{}
			byProd[pid] = agg
		}
		txType, _ := tx["type"].(string)
		switch txType {
		case "PURCHASE_IN":
			agg.InboundBooks += toInt(tx["qtyChangeBooks"])
		case "SALE_OUT":
			agg.SaleTickets += -toInt(tx["qtyChangeTickets"])
		case "TRANSFER_IN", "TRANSFER_OUT":
			agg.TransferBooks += toInt(tx["qtyChangeBooks"])
		}
	}

	rows := make([]map[string]interface{}, 0, len(productsList))
	totalStockValue := 0
	for _, p := range productsList {
		pid, _ := p["id"].(string)
		denom := toInt(p["denomination"])
		tpb := toInt(p["ticketsPerBook"])
		if tpb <= 0 {
			tpb = 100
		}
		books, loose := countScopedStock(p, storeID)
		totalTickets := books*tpb + loose
		val := totalTickets * denom
		totalStockValue += val
		mv := byProd[pid]
		if mv == nil {
			mv = &movementAgg{}
		}
		rows = append(rows, map[string]interface{}{
			"productId":      pid,
			"gameNo":         p["gameNo"],
			"name":           p["name"],
			"denomination":   denom,
			"ticketsPerBook": tpb,
			"books":          books,
			"looseTickets":   loose,
			"totalTickets":   totalTickets,
			"stockFaceValue": val,
			"inboundBooks":   mv.InboundBooks,
			"saleTickets":    mv.SaleTickets,
			"transferBooks":  mv.TransferBooks,
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok":                  true,
		"engine":              "go-core-v1",
		"storeId":             storeID,
		"productCount":        len(rows),
		"totalStockFaceValue": totalStockValue,
		"rows":                rows,
	})
}

func resolveAuthorizedReportStore(w http.ResponseWriter, r *http.Request) (string, bool) {
	requested := strings.TrimSpace(r.URL.Query().Get("storeId"))
	if requested == "" {
		requested = "ALL"
	}
	user := middleware.GetAuthUser(r.Context())
	if user != nil && !user.IsHQ {
		if requested != "ALL" && requested != user.StoreID {
			writeJSON(w, http.StatusForbidden, map[string]interface{}{
				"ok": false, "errorCode": "CROSS_STORE_FORBIDDEN", "error": "分店帳號禁止查詢他店營運報表",
			})
			return "", false
		}
		return user.StoreID, true
	}
	return requested, true
}

func (s *ReportService) readCurrentSyncVersion(ctx context.Context) int64 {
	snap, err := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_sync_meta_v1").Get(ctx)
	if err != nil || !snap.Exists() {
		return 1
	}
	if v, ok := snap.Data()["version"].(int64); ok {
		return v
	}
	return 1
}

func (s *ReportService) readMirrorSlice(ctx context.Context, docKey string) ([]map[string]interface{}, error) {
	snap, err := s.fsClient.Collection("scratch_lottery_store").Doc(docKey).Get(ctx)
	if err != nil {
		if strings.Contains(err.Error(), "NotFound") {
			return []map[string]interface{}{}, nil
		}
		return nil, err
	}
	raw, _ := snap.Data()["payload"].([]interface{})
	out := make([]map[string]interface{}, 0, len(raw))
	for _, it := range raw {
		if m, ok := it.(map[string]interface{}); ok {
			out = append(out, m)
		}
	}
	return out, nil
}

func countScopedStock(prod map[string]interface{}, storeID string) (int, int) {
	keys := []string{"stockHQ", "stockBranchA", "stockBranchB", "stockBranchC"}
	switch storeID {
	case "HQ":
		keys = []string{"stockHQ"}
	case "BRANCH_A":
		keys = []string{"stockBranchA"}
	case "BRANCH_B":
		keys = []string{"stockBranchB"}
	case "BRANCH_C":
		keys = []string{"stockBranchC"}
	}
	books, loose := 0, 0
	for _, k := range keys {
		if b, ok := prod[k].(map[string]interface{}); ok {
			books += toInt(b["books"])
			loose += toInt(b["looseTickets"])
		}
	}
	return books, loose
}

func extractDatePrefix(m map[string]interface{}, fields ...string) string {
	for _, f := range fields {
		if str, ok := m[f].(string); ok && len(str) >= 10 {
			return str[:10]
		}
	}
	return ""
}

func toInt(v interface{}) int {
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case float64:
		return int(n)
	default:
		return 0
	}
}

func writeJSON(w http.ResponseWriter, status int, payload interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
