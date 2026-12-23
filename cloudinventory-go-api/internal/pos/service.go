package pos

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"cloud.google.com/go/firestore"
	"cloudinventory-go-api/internal/middleware"
	"cloudinventory-go-api/internal/sync"
)

var storeToStockKey = map[string]string{
	"HQ":       "stockHQ",
	"BRANCH_A": "stockBranchA",
	"BRANCH_B": "stockBranchB",
	"BRANCH_C": "stockBranchC",
}

type DomainError struct {
	Status  int
	Code    string
	Message string
}

func (e *DomainError) Error() string { return e.Message }

type StockDelta struct {
	ProductID      string `json:"productId"`
	StockKey       string `json:"stockKey"`
	DBooks         int    `json:"dBooks"`
	DLoose         int    `json:"dLoose"`
	DOpened        int    `json:"dOpened,omitempty"`
	TicketsPerBook int    `json:"ticketsPerBook,omitempty"`
}

type CheckoutRequest struct {
	TransactionID string                   `json:"transactionId"`
	StoreID       string                   `json:"storeId"`
	OrgID         string                   `json:"orgId"`
	ClientID      string                   `json:"clientId"`
	Timestamp     int64                    `json:"timestamp"`
	Sale          map[string]interface{}   `json:"sale"`
	StockDeltas   []StockDelta             `json:"stockDeltas"`
	SoldTickets   []map[string]interface{} `json:"soldTickets"`
	InventoryTxs  []map[string]interface{} `json:"inventoryTxs"`
}

// SellTickets 嚴格原子扣庫純函式：防止高併發超賣或負庫存
func SellTickets(books, loose, perBook, qty int) (nextBooks, nextLoose, opened int, err error) {
	if books < 0 || loose < 0 || perBook <= 0 || qty <= 0 {
		return 0, 0, 0, &DomainError{Status: http.StatusBadRequest, Code: "INVALID_STOCK_INPUT", Message: "庫存或銷售張數參數無效"}
	}
	if qty > loose {
		opened = int(math.Ceil(float64(qty-loose) / float64(perBook)))
	}
	if opened > books {
		return 0, 0, 0, &DomainError{
			Status:  http.StatusConflict,
			Code:    "INSUFFICIENT_STOCK",
			Message: fmt.Sprintf("門市庫存不足：需拆封 %d 本，目前僅剩 %d 本 %d 散張", opened, books, loose),
		}
	}
	remaining := loose + opened*perBook - qty
	if remaining < 0 {
		return 0, 0, 0, &DomainError{Status: http.StatusConflict, Code: "INSUFFICIENT_STOCK", Message: "扣庫後散張數不可為負"}
	}
	return books - opened, remaining, opened, nil
}

type CheckoutService struct {
	fsClient     *firestore.Client
	productCache *sync.ProductCacheService
}

func NewCheckoutService(fsClient *firestore.Client, productCache *sync.ProductCacheService) *CheckoutService {
	return &CheckoutService{
		fsClient:     fsClient,
		productCache: productCache,
	}
}

// HandleCheckout 處理 POST /api/v1/pos/checkout（Idempotency-Key Header + 單一 Firestore Transaction 原子扣庫與建單）
func (s *CheckoutService) HandleCheckout(w http.ResponseWriter, r *http.Request) {
	var req CheckoutRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "INVALID_JSON", "error": "請求 JSON 格式無效",
		})
		return
	}

	idemKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey == "" {
		idemKey = strings.TrimSpace(req.TransactionID)
	}
	if idemKey == "" || len(idemKey) > 128 {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "INVALID_IDEMPOTENCY_KEY",
			"error": "缺少或無效的 Idempotency-Key 冪等防呆標頭",
		})
		return
	}

	saleID, _ := req.Sale["id"].(string)
	if req.Sale == nil || strings.TrimSpace(saleID) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "INVALID_SALE_PAYLOAD", "error": "缺少有效的銷貨單資料",
		})
		return
	}

	storeID := strings.TrimSpace(req.StoreID)
	if storeID == "" {
		if st, ok := req.Sale["storeId"].(string); ok {
			storeID = strings.TrimSpace(st)
		}
	}
	expectedStockKey, validStore := storeToStockKey[storeID]
	if !validStore {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "INVALID_STORE_ID", "error": "無效的門市識別碼 (storeId)",
		})
		return
	}

	authUser := middleware.GetAuthUser(r.Context())
	if status, code, msg := middleware.CheckStoreScope(authUser, storeID); status != 0 {
		writeJSON(w, status, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": code, "error": msg,
		})
		return
	}
	for _, d := range req.StockDeltas {
		if d.StockKey != "" && d.StockKey != expectedStockKey {
			writeJSON(w, http.StatusForbidden, map[string]interface{}{
				"ok": false, "committed": false, "errorCode": "CROSS_STORE_FORBIDDEN",
				"error": fmt.Sprintf("禁止跨店扣除他店庫存欄位 (%s)", d.StockKey),
			})
			return
		}
	}

	orgID := strings.TrimSpace(req.OrgID)
	if orgID == "" {
		orgID = "default-org"
	}
	opID := fmt.Sprintf("sale_op_%s_%s", storeID, idemKey)
	opKey := fmt.Sprintf("org=%s|store=%s|type=sale|id=%s", orgID, storeID, opID)
	opHash := sha256.Sum256([]byte(opKey))
	opDocID := "op_" + hex.EncodeToString(opHash[:])[:48]
	digest := computeCheckoutDigest(storeID, saleID, req.StockDeltas, req.Sale)

	if s.fsClient == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "FIRESTORE_UNAVAILABLE", "error": "Firestore 連線池未就緒",
		})
		return
	}

	var (
		idempotentReplay bool
		committedVersion int64
		updatedProducts  []map[string]interface{}
		nowISO           = time.Now().In(taipeiZone()).Format(time.RFC3339)
	)

	txErr := s.fsClient.RunTransaction(r.Context(), func(ctx context.Context, tx *firestore.Transaction) error {
		idemRef := s.fsClient.Collection("scratch_idempotency_ops_v1").Doc(opDocID)
		prodRef := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_products_v1")
		salesRef := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_sales_v1")
		soldRef := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_sold_tickets_v1")
		invTxRef := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_inventory_tx_v1")
		metaRef := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_sync_meta_v1")

		// 1. 檢查 Idempotency-Key 是否已提交過
		idemSnap, err := tx.Get(idemRef)
		if err == nil && idemSnap.Exists() {
			prevDigest, _ := idemSnap.Data()["digest"].(string)
			if prevDigest != "" && prevDigest != digest {
				return &DomainError{
					Status:  http.StatusConflict,
					Code:    "IDEMPOTENCY_CONFLICT",
					Message: "相同 Idempotency-Key 不可用於不同結帳內容",
				}
			}
			idempotentReplay = true
			if v, ok := idemSnap.Data()["version"].(int64); ok {
				committedVersion = v
			}
			if rawUpd, ok := idemSnap.Data()["updatedProducts"].([]interface{}); ok {
				for _, it := range rawUpd {
					if m, ok := it.(map[string]interface{}); ok {
						updatedProducts = append(updatedProducts, m)
					}
				}
			}
			return nil
		}

		// 2. 讀取商品主檔、已售票號與現有銷貨單（Firestore Transaction 要求所有讀取先於寫入）
		docs, err := tx.GetAll([]*firestore.DocumentRef{prodRef, salesRef, soldRef, invTxRef, metaRef})
		if err != nil {
			return err
		}
		prodList := extractMapSlice(docs[0])
		salesList := extractMapSlice(docs[1])
		soldList := extractMapSlice(docs[2])
		invTxList := extractMapSlice(docs[3])

		committedVersion = 1
		if docs[4].Exists() {
			if v, ok := docs[4].Data()["version"].(int64); ok {
				committedVersion = v + 1
			}
		}

		// 3. 驗證票號未曾售出（防止併發雙賣同一張刮刮樂）
		existingSerials := make(map[string]bool, len(soldList))
		for _, st := range soldList {
			if ser, ok := st["serial"].(string); ok && ser != "" {
				if status, _ := st["status"].(string); status != "VOIDED" {
					existingSerials[ser] = true
				}
			}
		}
		for _, incoming := range req.SoldTickets {
			ser, _ := incoming["serial"].(string)
			if ser != "" && existingSerials[ser] {
				return &DomainError{
					Status:  http.StatusConflict,
					Code:    "DUPLICATE_TICKET_SOLD",
					Message: fmt.Sprintf("彩券票號 %s 已被其他收銀台售出，請重新確認", ser),
				}
			}
		}

		// 4. 原子扣除各期別門市庫存（嚴格防止負庫存與超賣）
		prodIndex := make(map[string]int, len(prodList))
		for i, p := range prodList {
			if id, _ := p["id"].(string); id != "" {
				prodIndex[id] = i
			}
		}

		touchedMap := make(map[string]map[string]interface{})
		for _, delta := range req.StockDeltas {
			idx, exists := prodIndex[delta.ProductID]
			if !exists {
				return &DomainError{
					Status:  http.StatusNotFound,
					Code:    "PRODUCT_NOT_FOUND",
					Message: fmt.Sprintf("查無刮刮樂商品主檔 (%s)", delta.ProductID),
				}
			}
			prod := prodList[idx]
			perBook := asInt(prod["ticketsPerBook"], delta.TicketsPerBook)
			if perBook <= 0 {
				perBook = 100
			}
			bucket, _ := prod[expectedStockKey].(map[string]interface{})
			if bucket == nil {
				bucket = map[string]interface{}{"books": 0, "looseTickets": 0}
			}
			curBooks := asInt(bucket["books"], 0)
			curLoose := asInt(bucket["looseTickets"], 0)

			totalReduceTickets := (-delta.DBooks)*perBook + (-delta.DLoose)
			var nextBooks, nextLoose int
			if totalReduceTickets > 0 {
				nb, nl, _, err := SellTickets(curBooks, curLoose, perBook, totalReduceTickets)
				if err != nil {
					return err
				}
				nextBooks, nextLoose = nb, nl
			} else {
				nextBooks = curBooks + delta.DBooks
				nextLoose = curLoose + delta.DLoose
				if nextBooks < 0 || nextLoose < 0 {
					return &DomainError{Status: http.StatusConflict, Code: "INSUFFICIENT_STOCK", Message: "門市庫存不足"}
				}
			}

			bucket["books"] = nextBooks
			bucket["looseTickets"] = nextLoose
			prod[expectedStockKey] = bucket
			prod["currentStock"] = computeTotalProductTickets(prod, perBook)
			prod["updatedAt"] = nowISO
			prodList[idx] = prod
			touchedMap[delta.ProductID] = prod
		}

		updatedProducts = make([]map[string]interface{}, 0, len(touchedMap))
		for _, p := range touchedMap {
			updatedProducts = append(updatedProducts, p)
		}

		// 5. 同一個 Transaction 內「寫入 Idempotency-Key → 扣除各期別庫存 → 建立銷貨單與流水」一次 Commit！
		req.Sale["clientTxId"] = idemKey
		nextSales := prependBounded(req.Sale, salesList, 280)
		nextSold := prependManyBounded(req.SoldTickets, soldList, 280)
		nextInvTx := prependManyBounded(req.InventoryTxs, invTxList, 280)
		nowMs := time.Now().UnixMilli()
		clientID := nonEmpty(req.ClientID, "go-core-pos")

		if err := tx.Create(idemRef, map[string]interface{}{
			"id":              opDocID,
			"opKey":           opKey,
			"token":           opID,
			"orgId":           orgID,
			"storeId":         storeID,
			"opType":          "sale",
			"digest":          digest,
			"version":         committedVersion,
			"lastUpdated":     nowISO,
			"createdAt":       nowISO,
			"updatedProducts": updatedProducts,
			"clientId":        clientID,
		}); err != nil {
			return err
		}

		if err := tx.Set(prodRef, buildMirrorEnvelope(prodList, committedVersion, nowISO, nowMs, clientID)); err != nil {
			return err
		}
		if err := tx.Set(salesRef, buildMirrorEnvelope(nextSales, committedVersion, nowISO, nowMs, clientID)); err != nil {
			return err
		}
		if len(req.SoldTickets) > 0 {
			if err := tx.Set(soldRef, buildMirrorEnvelope(nextSold, committedVersion, nowISO, nowMs, clientID)); err != nil {
				return err
			}
		}
		if len(req.InventoryTxs) > 0 {
			if err := tx.Set(invTxRef, buildMirrorEnvelope(nextInvTx, committedVersion, nowISO, nowMs, clientID)); err != nil {
				return err
			}
		}
		return tx.Set(metaRef, map[string]interface{}{
			"version":   committedVersion,
			"updatedAt": nowISO,
			"timestamp": nowMs,
			"clientId":  clientID,
		}, firestore.MergeAll)
	})

	if txErr != nil {
		var domErr *DomainError
		if errors.As(txErr, &domErr) {
			writeJSON(w, domErr.Status, map[string]interface{}{
				"ok": false, "committed": false, "errorCode": domErr.Code, "error": domErr.Message,
			})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "TRANSACTION_FAILED", "error": "結帳原子交易執行失敗，請重試",
		})
		return
	}

	if !idempotentReplay && s.productCache != nil {
		s.productCache.Invalidate()
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok":               true,
		"committed":        true,
		"engine":           "go-core-v1",
		"idempotencyKey":   idemKey,
		"transactionId":    idemKey,
		"opId":             opID,
		"saleId":           saleID,
		"storeId":          storeID,
		"version":          committedVersion,
		"digest":           digest,
		"lastUpdated":      nowISO,
		"timestamp":        time.Now().UnixMilli(),
		"updatedProducts":  updatedProducts,
		"idempotentReplay": idempotentReplay,
	})
}

func computeCheckoutDigest(storeID, saleID string, deltas []StockDelta, sale map[string]interface{}) string {
	totalAmt := asInt(sale["totalAmount"], 0)
	canonical, _ := json.Marshal(map[string]interface{}{
		"storeId":     storeID,
		"saleId":      saleID,
		"totalAmount": totalAmt,
		"stockDeltas": deltas,
	})
	sum := sha256.Sum256(canonical)
	return hex.EncodeToString(sum[:])
}

func computeTotalProductTickets(prod map[string]interface{}, perBook int) int {
	total := 0
	for _, sk := range []string{"stockHQ", "stockBranchA", "stockBranchB", "stockBranchC"} {
		if b, ok := prod[sk].(map[string]interface{}); ok {
			books := asInt(b["books"], 0)
			loose := asInt(b["looseTickets"], 0)
			if books > 0 {
				total += books * perBook
			}
			if loose > 0 {
				total += loose
			}
		}
	}
	return total
}

func extractMapSlice(snap *firestore.DocumentSnapshot) []map[string]interface{} {
	if snap == nil || !snap.Exists() {
		return []map[string]interface{}{}
	}
	raw, ok := snap.Data()["payload"].([]interface{})
	if !ok {
		return []map[string]interface{}{}
	}
	out := make([]map[string]interface{}, 0, len(raw))
	for _, it := range raw {
		if m, ok := it.(map[string]interface{}); ok {
			out = append(out, m)
		}
	}
	return out
}

func prependBounded(item map[string]interface{}, existing []map[string]interface{}, maxRows int) []map[string]interface{} {
	id, _ := item["id"].(string)
	out := make([]map[string]interface{}, 0, minInt(len(existing)+1, maxRows))
	out = append(out, item)
	for _, ex := range existing {
		if len(out) >= maxRows {
			break
		}
		if exID, _ := ex["id"].(string); id != "" && exID == id {
			continue
		}
		out = append(out, ex)
	}
	return out
}

func prependManyBounded(items, existing []map[string]interface{}, maxRows int) []map[string]interface{} {
	if len(items) == 0 {
		return existing
	}
	seen := make(map[string]bool, len(items))
	out := make([]map[string]interface{}, 0, minInt(len(items)+len(existing), maxRows))
	for _, it := range items {
		if len(out) >= maxRows {
			break
		}
		if id, _ := it["id"].(string); id != "" {
			seen[id] = true
		}
		out = append(out, it)
	}
	for _, ex := range existing {
		if len(out) >= maxRows {
			break
		}
		if id, _ := ex["id"].(string); id != "" && seen[id] {
			continue
		}
		out = append(out, ex)
	}
	return out
}

func buildMirrorEnvelope(payload interface{}, version int64, updatedAt string, tsMs int64, clientID string) map[string]interface{} {
	return map[string]interface{}{
		"payload":   payload,
		"version":   version,
		"updatedAt": updatedAt,
		"timestamp": tsMs,
		"clientId":  clientID,
	}
}

func asInt(v interface{}, fallback int) int {
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case float64:
		return int(n)
	default:
		return fallback
	}
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func nonEmpty(v, fallback string) string {
	if strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return fallback
}

func taipeiZone() *time.Location {
	loc, err := time.LoadLocation("Asia/Taipei")
	if err != nil {
		return time.FixedZone("CST", 8*3600)
	}
	return loc
}

func writeJSON(w http.ResponseWriter, status int, payload interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
