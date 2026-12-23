package config

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"strings"
)

// Config 保存 Cloud Run (asia-east1) Go 核心服務環境設定
type Config struct {
	Port                string
	Region              string
	FirestoreProjectID  string
	FirestoreDatabaseID string
	SessionSecret       string
	RequireAPIAuth      bool
	AllowedOrigins      map[string]struct{}
}

// Load 從環境變數載入設定，若未設定 SESSION_SECRET 則自動產生記憶體隨機 32-byte 金鑰（絕不硬編碼密鑰）
func Load() Config {
	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "8080"
	}

	region := strings.TrimSpace(os.Getenv("CLOUD_RUN_REGION"))
	if region == "" {
		region = "asia-east1"
	}

	projectID := strings.TrimSpace(os.Getenv("FIRESTORE_PROJECT_ID"))
	if projectID == "" {
		projectID = strings.TrimSpace(os.Getenv("GOOGLE_CLOUD_PROJECT"))
	}

	dbID := strings.TrimSpace(os.Getenv("FIRESTORE_DATABASE_ID"))
	if dbID == "" {
		dbID = "(default)"
	}

	secret := strings.TrimSpace(os.Getenv("SESSION_SECRET"))
	if secret == "" {
		secret = strings.TrimSpace(os.Getenv("JWT_SECRET"))
	}
	if secret == "" {
		buf := make([]byte, 32)
		_, _ = rand.Read(buf)
		secret = hex.EncodeToString(buf)
	}

	requireAuth := strings.EqualFold(strings.TrimSpace(os.Getenv("REQUIRE_API_AUTH")), "true") ||
		strings.TrimSpace(os.Getenv("K_SERVICE")) != ""

	origins := make(map[string]struct{})
	rawOrigins := strings.TrimSpace(os.Getenv("ALLOWED_ORIGINS"))
	if rawOrigins != "" {
		for _, part := range strings.Split(rawOrigins, ",") {
			clean := strings.TrimRight(strings.TrimSpace(part), "/")
			if clean != "" && clean != "*" {
				origins[clean] = struct{}{}
			}
		}
	}

	return Config{
		Port:                port,
		Region:              region,
		FirestoreProjectID:  projectID,
		FirestoreDatabaseID: dbID,
		SessionSecret:       secret,
		RequireAPIAuth:      requireAuth,
		AllowedOrigins:      origins,
	}
}
