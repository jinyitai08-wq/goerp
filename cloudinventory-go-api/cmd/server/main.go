package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os/signal"
	"syscall"
	"time"

	"cloud.google.com/go/firestore"
	"cloudinventory-go-api/internal/config"
	"cloudinventory-go-api/internal/inventory"
	"cloudinventory-go-api/internal/middleware"
	"cloudinventory-go-api/internal/pos"
	"cloudinventory-go-api/internal/report"
	"cloudinventory-go-api/internal/sync"
	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
)

func main() {
	startedAt := time.Now()
	cfg := config.Load()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// 全域復用 Firestore gRPC 長連線池（啟動時初始化一次，絕不在 HTTP Request 內重複建立連線）
	var (
		fsClient *firestore.Client
		err      error
	)
	if cfg.FirestoreProjectID != "" {
		fsClient, err = firestore.NewClientWithDatabase(ctx, cfg.FirestoreProjectID, cfg.FirestoreDatabaseID)
		if err != nil {
			log.Fatalf("[FATAL] 初始化 Firestore gRPC 長連線池失敗: %v", err)
		}
		defer func() {
			_ = fsClient.Close()
		}()
	}

	productCacheSvc := sync.NewProductCacheService(fsClient, 5*time.Second)
	posCheckoutSvc := pos.NewCheckoutService(fsClient, productCacheSvc)
	batchInboundSvc := inventory.NewBatchInboundService(fsClient, productCacheSvc)
	reportSvc := report.NewReportService(fsClient)

	r := chi.NewRouter()
	r.Use(chimw.Recoverer)
	r.Use(middleware.RequestTiming)
	r.Use(middleware.SecureCORS(cfg))

	// 極速健康檢查端點 (< 5ms)
	r.Get("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"ok":            true,
			"status":        "ok",
			"service":       "cloudinventory-go-api",
			"engine":        "go-core-v1",
			"region":        cfg.Region,
			"dbPoolReady":   fsClient != nil,
			"uptimeSeconds": int64(time.Since(startedAt).Seconds()),
		})
	})

	// 5 大核心 V1 模組路由（經輕量 HMAC/JWT Session Middleware 與門市權限驗證保護）
	r.Route("/api/v1", func(v1 chi.Router) {
		v1.Use(middleware.AuthVerifier(cfg, fsClient))

		v1.Get("/sync/products", productCacheSvc.HandleSyncProducts)
		v1.Post("/inventory/batch", batchInboundSvc.HandleBatchInbound)
		v1.Post("/pos/checkout", posCheckoutSvc.HandleCheckout)
		v1.Get("/reports/daily", reportSvc.HandleDailyReport)
		v1.Get("/reports/reconciliation", reportSvc.HandleReconciliationReport)
	})

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           r,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		log.Printf("[cloudinventory-go-api] Listening on :%s (region=%s, db=%s)", cfg.Port, cfg.Region, cfg.FirestoreDatabaseID)
		if serveErr := srv.ListenAndServe(); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			log.Fatalf("[FATAL] HTTP Server error: %v", serveErr)
		}
	}()

	<-ctx.Done()
	log.Println("[cloudinventory-go-api] Shutting down gracefully...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}
