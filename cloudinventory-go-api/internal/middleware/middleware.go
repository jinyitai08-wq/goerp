package middleware

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"cloud.google.com/go/firestore"
	"cloudinventory-go-api/internal/config"
)

type ctxKey string

const authUserCtxKey ctxKey = "auth_user"

// AuthContext 保存經伺服器端權威驗證之使用者與門市範圍
type AuthContext struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Name     string `json:"name"`
	Role     string `json:"role"`
	StoreID  string `json:"storeId"`
	IsHQ     bool   `json:"isHQ"`
	JTI      string `json:"jti"`
}

type sessionClaims struct {
	Sub      string `json:"sub"`
	Username string `json:"username"`
	IAT      int64  `json:"iat"`
	EXP      int64  `json:"exp"`
	JTI      string `json:"jti"`
}

var validStores = map[string]bool{
	"HQ":       true,
	"BRANCH_A": true,
	"BRANCH_B": true,
	"BRANCH_C": true,
}

var hqRoles = map[string]bool{
	"admin":        true,
	"hq_admin":     true,
	"hq_warehouse": true,
	"hq_finance":   true,
}

// GetAuthUser 從 Request Context 取得已驗證身分
func GetAuthUser(ctx context.Context) *AuthContext {
	if val, ok := ctx.Value(authUserCtxKey).(*AuthContext); ok {
		return val
	}
	return nil
}

type timingResponseWriter struct {
	http.ResponseWriter
	startedAt   time.Time
	wroteHeader bool
}

func (w *timingResponseWriter) WriteHeader(statusCode int) {
	if !w.wroteHeader {
		w.wroteHeader = true
		durMs := float64(time.Since(w.startedAt).Microseconds()) / 1000.0
		w.Header().Set("X-Response-Time", fmt.Sprintf("%.2fms", durMs))
	}
	w.ResponseWriter.WriteHeader(statusCode)
}

func (w *timingResponseWriter) Write(b []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(b)
}

// RequestTiming 精確量測每個 API 請求耗時並寫入 X-Response-Time 標頭
func RequestTiming(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tw := &timingResponseWriter{
			ResponseWriter: w,
			startedAt:      time.Now(),
		}
		next.ServeHTTP(tw, r)
	})
}

// SecureCORS 嚴格檢核允許來源白名單，絕不對受保護 API 使用 wildcard (*)
func SecureCORS(cfg config.Config) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := strings.TrimRight(strings.TrimSpace(r.Header.Get("Origin")), "/")
			if origin != "" {
				_, allowed := cfg.AllowedOrigins[origin]
				if !allowed && (strings.HasPrefix(origin, "http://localhost:") || strings.HasPrefix(origin, "http://127.0.0.1:")) {
					allowed = true
				}
				if allowed {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Vary", "Origin")
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key, If-None-Match, X-Auth-Token")
					w.Header().Set("Access-Control-Expose-Headers", "ETag, X-Response-Time, X-Cache-Status")
				}
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// AuthVerifier 驗證與現有系統相容之 HMAC-SHA256 Bearer Session Token 並回查 Firestore 權威帳號狀態
func AuthVerifier(cfg config.Config, fsClient *firestore.Client) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token := extractBearerToken(r)
			if token == "" {
				if cfg.RequireAPIAuth {
					writeAuthError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "請先登入系統並攜帶有效授權憑證")
					return
				}
				next.ServeHTTP(w, r)
				return
			}

			claims, ok := verifySignedSessionToken(token, cfg.SessionSecret)
			if !ok {
				writeAuthError(w, http.StatusUnauthorized, "INVALID_TOKEN", "登入憑證無效或已過期，請重新登入")
				return
			}

			authCtx, status, errCode, errMsg := resolveAuthoritativeUser(r.Context(), fsClient, claims)
			if authCtx == nil {
				writeAuthError(w, status, errCode, errMsg)
				return
			}

			ctx := context.WithValue(r.Context(), authUserCtxKey, authCtx)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// CheckStoreScope 驗證分店帳號不可跨店讀寫他店單據或庫存
func CheckStoreScope(user *AuthContext, targetStoreID string) (int, string, string) {
	if user == nil || user.IsHQ {
		return 0, "", ""
	}
	if !validStores[user.StoreID] {
		return http.StatusForbidden, "MISSING_STORE_SCOPE", "帳號缺少有效門市歸屬，已拒絕存取"
	}
	if targetStoreID != "" && targetStoreID != "ALL" && targetStoreID != user.StoreID {
		return http.StatusForbidden, "CROSS_STORE_FORBIDDEN", fmt.Sprintf("禁止跨店操作：僅允許操作所屬門市 (%s)", user.StoreID)
	}
	return 0, "", ""
}

func extractBearerToken(r *http.Request) string {
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authHeader) > 7 && strings.EqualFold(authHeader[:7], "Bearer ") {
		return strings.TrimSpace(authHeader[7:])
	}
	if alt := strings.TrimSpace(r.Header.Get("X-Auth-Token")); alt != "" {
		return alt
	}
	return ""
}

func verifySignedSessionToken(token, secret string) (*sessionClaims, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return nil, false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(parts[0]))
	expectedSig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if !hmac.Equal([]byte(parts[1]), []byte(expectedSig)) {
		return nil, false
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, false
	}
	var claims sessionClaims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return nil, false
	}
	if claims.Sub == "" || time.Now().Unix() > claims.EXP {
		return nil, false
	}
	return &claims, true
}

func resolveAuthoritativeUser(ctx context.Context, fsClient *firestore.Client, claims *sessionClaims) (*AuthContext, int, string, string) {
	if fsClient == nil {
		isHQ := claims.Username == "admin"
		storeID := "BRANCH_A"
		if isHQ {
			storeID = "HQ"
		}
		return &AuthContext{
			ID:       claims.Sub,
			Username: claims.Username,
			Name:     claims.Username,
			Role:     "admin",
			StoreID:  storeID,
			IsHQ:     isHQ,
			JTI:      claims.JTI,
		}, 0, "", ""
	}

	snap, err := fsClient.Collection("scratch_lottery_store").Doc("scratch_accounts_v1").Get(ctx)
	if err != nil || !snap.Exists() {
		return nil, http.StatusServiceUnavailable, "AUTH_STORE_UNAVAILABLE", "無法連線至權威帳號資料庫驗證身分"
	}

	rawPayload, _ := snap.Data()["payload"].([]interface{})
	for _, entry := range rawPayload {
		acc, ok := entry.(map[string]interface{})
		if !ok {
			continue
		}
		id, _ := acc["id"].(string)
		uname, _ := acc["username"].(string)
		if id == claims.Sub || (uname != "" && strings.EqualFold(uname, claims.Username)) {
			if active, hasActive := acc["isActive"].(bool); hasActive && !active {
				return nil, http.StatusForbidden, "ACCOUNT_DISABLED", "此帳號已停用，禁止執行任何操作"
			}
			role, _ := acc["role"].(string)
			if role == "" {
				role = "branch_staff"
			}
			storeID, _ := acc["storeId"].(string)
			isHQ := hqRoles[role] || storeID == "HQ"
			if !validStores[storeID] && isHQ {
				storeID = "HQ"
			}
			name, _ := acc["name"].(string)
			if name == "" {
				name = uname
			}
			return &AuthContext{
				ID:       id,
				Username: uname,
				Name:     name,
				Role:     role,
				StoreID:  storeID,
				IsHQ:     isHQ,
				JTI:      claims.JTI,
			}, 0, "", ""
		}
	}

	return nil, http.StatusUnauthorized, "ACCOUNT_NOT_FOUND", "查無此帳號或帳號已移除"
}

func writeAuthError(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"ok":        false,
		"errorCode": code,
		"error":     msg,
	})
}
