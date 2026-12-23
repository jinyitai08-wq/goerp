package sync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"cloud.google.com/go/firestore"
)

// ProductCacheService 以 Go 記憶體快取 (sync.RWMutex + sync.Map) 提供 < 50ms 開班主檔拉取與 ETag / 時間戳增量同步
type ProductCacheService struct {
	fsClient    *firestore.Client
	mu          sync.RWMutex
	byID        sync.Map
	orderedList []map[string]interface{}
	version     int64
	updatedAtMs int64
	etag        string
	expiresAt   time.Time
	cacheTTL    time.Duration
}

func NewProductCacheService(fsClient *firestore.Client, ttl time.Duration) *ProductCacheService {
	if ttl <= 0 {
		ttl = 5 * time.Second
	}
	return &ProductCacheService{
		fsClient: fsClient,
		cacheTTL: ttl,
	}
}

// Invalidate 在批次入庫或 POS 結帳異動庫存後立即刷新記憶體快取版本
func (s *ProductCacheService) Invalidate() {
	s.mu.Lock()
	s.expiresAt = time.Time{}
	s.mu.Unlock()
}

// UpdateProductsInCache 於原子交易成功後直接更新記憶體商品主檔，省去下一次讀取的資料庫 I/O
func (s *ProductCacheService) UpdateProductsInCache(products []map[string]interface{}, version int64) {
	raw, _ := json.Marshal(products)
	sum := sha256.Sum256(raw)
	etag := fmt.Sprintf(`"v1-prod-%d-%s"`, version, hex.EncodeToString(sum[:8]))
	nowMs := time.Now().UnixMilli()

	s.mu.Lock()
	defer s.mu.Unlock()
	s.orderedList = products
	s.version = version
	s.updatedAtMs = nowMs
	s.etag = etag
	s.expiresAt = time.Now().Add(s.cacheTTL)

	s.byID = sync.Map{}
	for _, p := range products {
		if id, ok := p["id"].(string); ok && id != "" {
			s.byID.Store(id, p)
		}
	}
}

func (s *ProductCacheService) ensureFresh(ctx context.Context) ([]map[string]interface{}, int64, int64, string, bool, error) {
	s.mu.RLock()
	if len(s.orderedList) > 0 && time.Now().Before(s.expiresAt) {
		list, ver, ts, etag := s.orderedList, s.version, s.updatedAtMs, s.etag
		s.mu.RUnlock()
		return list, ver, ts, etag, true, nil
	}
	s.mu.RUnlock()

	if s.fsClient == nil {
		return []map[string]interface{}{}, 1, time.Now().UnixMilli(), `"v1-prod-empty"`, false, nil
	}

	snap, err := s.fsClient.Collection("scratch_lottery_store").Doc("scratch_products_v1").Get(ctx)
	if err != nil && !strings.Contains(err.Error(), "NotFound") {
		return nil, 0, 0, "", false, err
	}

	var list []map[string]interface{}
	var version int64 = 1
	var updatedAtMs int64 = time.Now().UnixMilli()

	if snap != nil && snap.Exists() {
		data := snap.Data()
		if v, ok := toInt64(data["version"]); ok && v > 0 {
			version = v
		}
		if ts, ok := toInt64(data["timestamp"]); ok && ts > 0 {
			updatedAtMs = ts
		}
		if rawList, ok := data["payload"].([]interface{}); ok {
			list = make([]map[string]interface{}, 0, len(rawList))
			for _, item := range rawList {
				if m, ok := item.(map[string]interface{}); ok {
					list = append(list, m)
				}
			}
		}
	}

	s.UpdateProductsInCache(list, version)
	s.mu.RLock()
	etag := s.etag
	s.mu.RUnlock()
	return list, version, updatedAtMs, etag, false, nil
}

// HandleSyncProducts 處理 GET /api/v1/sync/products（支援 If-None-Match 304 與 ?since=<ms> 增量同步）
func (s *ProductCacheService) HandleSyncProducts(w http.ResponseWriter, r *http.Request) {
	products, version, updatedAtMs, etag, cacheHit, err := s.ensureFresh(r.Context())
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"ok":        false,
			"errorCode": "PRODUCT_SYNC_UNAVAILABLE",
			"error":     "無法自雲端資料庫同步商品主檔",
		})
		return
	}

	if cacheHit {
		w.Header().Set("X-Cache-Status", "HIT")
	} else {
		w.Header().Set("X-Cache-Status", "MISS")
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, no-cache, must-revalidate")

	if match := strings.TrimSpace(r.Header.Get("If-None-Match")); match != "" && match == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	sinceMs := int64(0)
	if rawSince := strings.TrimSpace(r.URL.Query().Get("since")); rawSince != "" {
		if parsed, err := strconv.ParseInt(rawSince, 10, 64); err == nil && parsed > 0 {
			sinceMs = parsed
		}
	}

	isIncremental := sinceMs > 0
	var resultProducts []map[string]interface{}
	if isIncremental {
		if sinceMs >= updatedAtMs {
			resultProducts = []map[string]interface{}{}
		} else {
			resultProducts = make([]map[string]interface{}, 0, len(products))
			for _, p := range products {
				itemTs := extractProductTimestampMs(p, updatedAtMs)
				if itemTs > sinceMs {
					resultProducts = append(resultProducts, p)
				}
			}
		}
	} else {
		resultProducts = products
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"ok":          true,
		"engine":      "go-core-v1",
		"cacheHit":    cacheHit,
		"etag":        etag,
		"version":     version,
		"serverTime":  updatedAtMs,
		"incremental": isIncremental,
		"fullSync":    !isIncremental,
		"totalCount":  len(products),
		"deltaCount":  len(resultProducts),
		"products":    resultProducts,
	})
}

func extractProductTimestampMs(p map[string]interface{}, fallback int64) int64 {
	if ts, ok := toInt64(p["updatedAtMs"]); ok && ts > 0 {
		return ts
	}
	for _, key := range []string{"updatedAt", "_updatedAt"} {
		if str, ok := p[key].(string); ok && str != "" {
			if parsed, err := time.Parse(time.RFC3339, str); err == nil {
				return parsed.UnixMilli()
			}
		}
	}
	return fallback
}

func toInt64(v interface{}) (int64, bool) {
	switch n := v.(type) {
	case int64:
		return n, true
	case int:
		return int64(n), true
	case float64:
		return int64(n), true
	default:
		return 0, false
	}
}
