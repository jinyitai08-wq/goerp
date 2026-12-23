package inventory

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"cloud.google.com/go/firestore"
	"cloudinventory-go-api/internal/middleware"
	"cloudinventory-go-api/internal/pos"
	"cloudinventory-go-api/internal/sync"
)

var (
	hyphenTicketPattern = regexp.MustCompile(`^\d{4,8}-\d{2,4}$`)
	dm10Pattern         = regexp.MustCompile(`^0\d{9}$`)
	dm11Pattern         = regexp.MustCompile(`^00\d{9}$`)
	rawDigits9To14      = regexp.MustCompile(`^\d{9,14}$`)
)

var storeToStockKey = map[string]string{
	"HQ":       "stockHQ",
	"BRANCH_A": "stockBranchA",
	"BRANCH_B": "stockBranchB",
	"BRANCH_C": "stockBranchC",
}

type BatchInboundRequest struct {
	BatchID              string                   `json:"batchId"`
	StoreID              string                   `json:"storeId"`
	OrgID                string                   `json:"orgId"`
	ClientID             string                   `json:"clientId"`
	Timestamp            int64                    `json:"timestamp"`
	Barcodes             []string                 `json:"barcodes,omitempty"`
	PurchaseOrders       []map[string]interface{} `json:"purchaseOrders"`
	InventoryTxs         []map[string]interface{} `json:"inventoryTxs"`
	StockDeltas          []pos.StockDelta         `json:"stockDeltas"`
	ProductMetaOverrides []map[string]interface{} `json:"productMetaOverrides"`
}

// ValidateTaiwanLotteryBarcode 預先檢核台彩整本/單張條碼或微型 DataMatrix 格式，於開啟資料庫交易前快速攔截異常條碼
func ValidateTaiwanLotteryBarcode(raw string) (string, bool) {
	clean := strings.TrimSpace(raw)
	if clean == "" || len(clean) > 64 {
		return "", false
	}
	if hyphenTicketPattern.MatchString(clean) {
		parts := strings.Split(clean, "-")
		return fmt.Sprintf("%s-%03s", parts[0], parts[1]), true
	}
	if dm10Pattern.MatchString(clean) {
		return fmt.Sprintf("%s-%s", clean[1:7], clean[7:10]), true
	}
	if dm11Pattern.MatchString(clean) {
		return fmt.Sprintf("%s-%s", clean[2:8], clean[8:11]), true
	}
	if rawDigits9To14.MatchString(clean) {
		return clean, true
	}
	return "", false
}

type BatchInboundService struct {
	fsClient     *firestore.Client
	productCache *sync.ProductCacheService
}

func NewBatchInboundService(fsClient *firestore.Client, productCache *sync.ProductCacheService) *BatchInboundService {
	return &BatchInboundService{
		fsClient:     fsClient,
		productCache: productCache,
	}
}

// HandleBatchInbound 處理 POST /api/v1/inventory/batch（一次處理 30~50+ 本刮刮樂條碼預驗證與單一批次原子寫入）
func (s *BatchInboundService) HandleBatchInbound(w http.ResponseWriter, r *http.Request) {
	var req BatchInboundRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "INVALID_JSON", "error": "請求 JSON 格式無效",
		})
		return
	}

	idemKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemKey == "" {
		idemKey = strings.TrimSpace(req.BatchID)
	}
	if idemKey == "" || len(idemKey) > 128 {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "INVALID_IDEMPOTENCY_KEY",
			"error": "缺少或無效的批次入庫 Idempotency-Key / batchId",
		})
		return
	}

	storeID := strings.TrimSpace(req.StoreID)
	expectedStockKey, validStore := storeToStockKey[storeID]
	if !validStore {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "INVALID_STORE_ID", "error": "無效的入庫門市識別碼 (storeId)",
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

	if len(req.Barcodes) > 500 || len(req.StockDeltas) > 500 {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "BATCH_TOO_LARGE", "error": "單次批次入庫上限為 500 本",
		})
		return
	}

	// 1. 條碼格式與批次內重刷預驗證（零資料庫開銷，瞬間攔截亂碼或同批重複本號）
	seenBarcodes := make(map[string]bool, len(req.Barcodes))
	normalizedBarcodes := make([]string, 0, len(req.Barcodes))
	for _, rawCode := range req.Barcodes {
		norm, ok := ValidateTaiwanLotteryBarcode(rawCode)
		if !ok {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{
				"ok": false, "committed": false, "errorCode": "INVALID_BARCODE_FORMAT",
				"error": fmt.Sprintf("條碼格式不符合台彩規範: %s", rawCode),
			})
			return
		}
		if seenBarcodes[norm] {
			writeJSON(w, http.StatusConflict, map[string]interface{}{
				"ok": false, "committed": false, "errorCode": "DUPLICATE_BARCODE_IN_BATCH",
				"error": fmt.Sprintf("批次清單內包含重複條碼: %s", norm),
			})
			return
		}
		seenBarcodes[norm] = true
		normalizedBarcodes = append(normalizedBarcodes, norm)
	}

	for _, d := range req.StockDeltas {
		if d.StockKey != "" && d.StockKey != expectedStockKey {
			writeJSON(w, http.StatusForbidden, map[string]interface{}{
				"ok": false, "committed": false, "errorCode": "CROSS_STORE_FORBIDDEN",
				"error": fmt.Sprintf("禁止跨店入庫至他店庫存欄位 (%s)", d.StockKey),
			})
			return
		}
	}

	if s.fsClient == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "FIRESTORE_UNAVAILABLE", "error": "Firestore 連線池未就緒",
		})
		return
	}

	orgID := strings.TrimSpace(req.OrgID)
	if orgID == "" {
		orgID = "default-org"
	}
	opID := fmt.Sprintf("inbound_batch_%s_%s", storeID, idemKey)
	opKey := fmt.Sprintf("org=%s|store=%s|type=inbound_batch|id=%s", orgID, storeID, opID)
	opHash := sha256.Sum256([]byte(opKey))
	opDocID := "op_" + hex.EncodeToString(opHash[:])[:48]
	digestBytes, _ := json.Marshal(map[string]interface{}{
		"storeId":     storeID,
		"stockDeltas": req.StockDeltas,
		"barcodes":    normalizedBarcodes,
	})
	digestSum := sha256.Sum256(digestBytes)
	digest := hex.EncodeToString(digestSum[:])

	var (
		idempotentReplay bool
		committedVersion int64
		updatedProducts  []map[string]interface{}
		loc, _           = time.LoadLocation("Asia/Taipei")
		nowISO           = time.Now().In(safeLoc(loc)).Format(time.RFC3339)
	)

	txErr := s.fsClient.RunTransaction(r.Context(), func(ctx context.Context, tx *firestore.Transaction) error {
		idemRef := s.fsClient.Collection("scratch_idempotency_ops_v1").Doc(opDocID)
		prodRef := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_products_v1")
		poRef := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_purchase_orders_v1")
		invTxRef := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_inventory_tx_v1")
		metaRef := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_sync_meta_v1")

		idemSnap, err := tx.Get(idemRef)
		if err == nil && idemSnap.Exists() {
			prevDigest, _ := idemSnap.Data()["digest"].(string)
			if prevDigest != "" && prevDigest != digest {
				return &pos.DomainError{
					Status:  http.StatusConflict,
					Code:    "IDEMPOTENCY_CONFLICT",
					Message: "相同批次入庫 Idempotency-Key 不可重複用於不同入庫清單",
				}
			}
			idempotentReplay = true
			if v, ok := idemSnap.Data()["version"].(int64); ok {
				committedVersion = v
			}
			return nil
		}

		docs, err := tx.GetAll([]*firestore.DocumentRef{prodRef, poRef, invTxRef, metaRef})
		if err != nil {
			return err
		}
		prodList := extractSlice(docs[0])
		poList := extractSlice(docs[1])
		invTxList := extractSlice(docs[2])

		committedVersion = 1
		if docs[3].Exists() {
			if v, ok := docs[3].Data()["version"].(int64); ok {
				committedVersion = v + 1
			}
		}

		prodIndex := make(map[string]int, len(prodList))
		for i, p := range prodList {
			if id, _ := p["id"].(string); id != "" {
				prodIndex[id] = i
			}
		}

		// 套用新商品或 activeBookInventory 覆寫
		for _, metaOverride := range req.ProductMetaOverrides {
			id, _ := metaOverride["id"].(string)
			if id == "" {
				continue
			}
			if idx, ok := prodIndex[id]; ok {
				if abi, hasAbi := metaOverride["activeBookInventory"]; hasAbi {
					prodList[idx]["activeBookInventory"] = abi
				}
			} else {
				prodIndex[id] = len(prodList)
				prodList = append(prodList, metaOverride)
			}
		}

		touched := make(map[string]map[string]interface{})
		for _, d := range req.StockDeltas {
			idx, ok := prodIndex[d.ProductID]
			if !ok {
				return &pos.DomainError{
					Status:  http.StatusNotFound,
					Code:    "PRODUCT_NOT_FOUND",
					Message: fmt.Sprintf("查無入庫商品主檔 (%s)", d.ProductID),
				}
			}
			prod := prodList[idx]
			bucket, _ := prod[expectedStockKey].(map[string]interface{})
			if bucket == nil {
				bucket = map[string]interface{}{"books": 0, "looseTickets": 0}
			}
			nextBooks := toInt(bucket["books"]) + d.DBooks
			nextLoose := toInt(bucket["looseTickets"]) + d.DLoose
			if nextBooks < 0 || nextLoose < 0 {
				return &pos.DomainError{Status: http.StatusConflict, Code: "INSUFFICIENT_STOCK", Message: "批次異動後庫存不可為負數"}
			}
			bucket["books"] = nextBooks
			bucket["looseTickets"] = nextLoose
			prod[expectedStockKey] = bucket
			prod["updatedAt"] = nowISO
			prodList[idx] = prod
			touched[d.ProductID] = prod
		}

		updatedProducts = make([]map[string]interface{}, 0, len(touched))
		for _, p := range touched {
			updatedProducts = append(updatedProducts, p)
		}

		nowMs := time.Now().UnixMilli()
		clientID := strings.TrimSpace(req.ClientID)
		if clientID == "" {
			clientID = "go-core-inbound"
		}

		if err := tx.Create(idemRef, map[string]interface{}{
			"id":              opDocID,
			"opKey":           opKey,
			"token":           opID,
			"orgId":           orgID,
			"storeId":         storeID,
			"opType":          "inbound_batch",
			"digest":          digest,
			"version":         committedVersion,
			"lastUpdated":     nowISO,
			"createdAt":       nowISO,
			"updatedProducts": updatedProducts,
			"clientId":        clientID,
		}); err != nil {
			return err
		}

		if err := tx.Set(prodRef, map[string]interface{}{
			"payload": prodList, "version": committedVersion, "updatedAt": nowISO, "timestamp": nowMs, "clientId": clientID,
		}); err != nil {
			return err
		}
		if len(req.PurchaseOrders) > 0 {
			nextPOs := mergeHeadBounded(req.PurchaseOrders, poList, 280)
			if err := tx.Set(poRef, map[string]interface{}{
				"payload": nextPOs, "version": committedVersion, "updatedAt": nowISO, "timestamp": nowMs, "clientId": clientID,
			}); err != nil {
				return err
			}
		}
		if len(req.InventoryTxs) > 0 {
			nextTxs := mergeHeadBounded(req.InventoryTxs, invTxList, 280)
			if err := tx.Set(invTxRef, map[string]interface{}{
				"payload": nextTxs, "version": committedVersion, "updatedAt": nowISO, "timestamp": nowMs, "clientId": clientID,
			}); err != nil {
				return err
			}
		}
		return tx.Set(metaRef, map[string]interface{}{
			"version": committedVersion, "updatedAt": nowISO, "timestamp": nowMs, "clientId": clientID,
		}, firestore.MergeAll)
	})

	if txErr != nil {
		if domErr, ok := txErr.(*pos.DomainError); ok {
			writeJSON(w, domErr.Status, map[string]interface{}{
				"ok": false, "committed": false, "errorCode": domErr.Code, "error": domErr.Message,
			})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]interface{}{
			"ok": false, "committed": false, "errorCode": "BATCH_WRITE_FAILED", "error": "批次入庫交易執行失敗",
		})
		return
	}

	if !idempotentReplay && s.productCache != nil {
		s.productCache.Invalidate()
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok":                 true,
		"committed":          true,
		"engine":             "go-core-v1",
		"idempotencyKey":     idemKey,
		"batchId":            idemKey,
		"opId":               opID,
		"storeId":            storeID,
		"version":            committedVersion,
		"digest":             digest,
		"validatedBarcodes":  len(normalizedBarcodes),
		"updatedProducts":    updatedProducts,
		"idempotentReplay":   idempotentReplay,
		"lastUpdated":        nowISO,
		"timestamp":          time.Now().UnixMilli(),
	})
}

func extractSlice(snap *firestore.DocumentSnapshot) []map[string]interface{} {
	if snap == nil || !snap.Exists() {
		return []map[string]interface{}{}
	}
	raw, _ := snap.Data()["payload"].([]interface{})
	out := make([]map[string]interface{}, 0, len(raw))
	for _, it := range raw {
		if m, ok := it.(map[string]interface{}); ok {
			out = append(out, m)
		}
	}
	return out
}

func mergeHeadBounded(incoming, existing []map[string]interface{}, maxRows int) []map[string]interface{} {
	seen := make(map[string]bool, len(incoming))
	out := make([]map[string]interface{}, 0, maxRows)
	for _, it := range incoming {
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

func safeLoc(loc *time.Location) *time.Location {
	if loc != nil {
		return loc
	}
	return time.FixedZone("CST", 8*3600)
}

func writeJSON(w http.ResponseWriter, status int, payload interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
