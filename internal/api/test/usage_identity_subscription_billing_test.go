package test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	. "cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/service"
	"gorm.io/gorm"
)

func ptrOf[T any](value T) *T {
	return &value
}

func subscriptionBillingRouter(db *gorm.DB) http.Handler {
	return NewRouter(nil, nil, nil, nil, AuthConfig{}, nil, "", OptionalProviders{UsageIdentity: service.NewUsageIdentityService(db)})
}

func readSubscriptionBillingJSON(t *testing.T, router http.Handler, method, path, body string) (int, map[string]any) {
	t.Helper()
	var request *http.Request
	if body == "" {
		request = httptest.NewRequest(method, path, nil)
	} else {
		request = httptest.NewRequest(method, path, strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	var decoded map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &decoded); err != nil {
		t.Fatalf("decode %s %s: %v (%s)", method, path, err, response.Body.String())
	}
	return response.Code, decoded
}

func TestUsageIdentityResponseMapsSubscriptionBilling(t *testing.T) {
	db := openAPITestDatabase(t)
	periodEnd := time.Date(2027, 2, 28, 18, 20, 0, 0, time.Local)
	lastRenewedAt := time.Date(2027, 1, 31, 18, 21, 0, 0, time.Local)
	rows := []entities.UsageIdentity{
		{
			ID: 1, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auth-1", Name: "Billed", Type: "codex",
			SubscriptionBillingAutoRenew:     ptrOf(false),
			SubscriptionBillingInterval:      ptrOf("month"),
			SubscriptionBillingIntervalCount: ptrOf(1),
			SubscriptionBillingAnchorDay:     ptrOf(31),
			SubscriptionBillingPeriodEnd:     &periodEnd,
			SubscriptionBillingLastRenewedAt: &lastRenewedAt,
			SubscriptionBillingLastRenewedBy: ptrOf("manual"),
		},
		{ID: 2, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auth-2", Name: "Unset", Type: "codex"},
		// AI Provider 即使库里有值也不对外暴露订阅信息。
		{
			ID: 3, AuthType: entities.UsageIdentityAuthTypeAIProvider, Identity: "provider-1", Name: "Provider", Type: "openai",
			SubscriptionBillingAutoRenew:     ptrOf(false),
			SubscriptionBillingInterval:      ptrOf("month"),
			SubscriptionBillingIntervalCount: ptrOf(1),
			SubscriptionBillingAnchorDay:     ptrOf(28),
			SubscriptionBillingPeriodEnd:     &periodEnd,
		},
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	router := subscriptionBillingRouter(db)

	status, body := readSubscriptionBillingJSON(t, router, http.MethodGet, "/api/v1/usage/identities/1", "")
	if status != http.StatusOK {
		t.Fatalf("status %d: %+v", status, body)
	}
	billing, ok := body["subscription_billing"].(map[string]any)
	if !ok {
		t.Fatalf("subscription_billing missing: %+v", body)
	}
	// 2 月 28 日到期、锚点 31 日：本期从 1 月 31 日开始；月周期的提醒/紧急期分别为 7 天和 3 天。
	want := map[string]any{
		"auto_renew":           false,
		"interval":             "month",
		"interval_count":       float64(1),
		"current_period_start": time.Date(2027, 1, 31, 18, 20, 0, 0, time.Local).Format(time.RFC3339Nano),
		"current_period_end":   periodEnd.Format(time.RFC3339Nano),
		"remind_at":            periodEnd.Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano),
		"urgent_at":            periodEnd.Add(-3 * 24 * time.Hour).Format(time.RFC3339Nano),
		"last_renewed_at":      lastRenewedAt.Format(time.RFC3339Nano),
		"last_renewed_by":      "manual",
	}
	for key, value := range want {
		if fmt.Sprint(billing[key]) != fmt.Sprint(value) {
			t.Fatalf("%s = %v, want %v (%+v)", key, billing[key], value, billing)
		}
	}

	for _, id := range []int{2, 3} {
		status, body := readSubscriptionBillingJSON(t, router, http.MethodGet, fmt.Sprintf("/api/v1/usage/identities/%d", id), "")
		if status != http.StatusOK {
			t.Fatalf("status %d: %+v", status, body)
		}
		if value, present := body["subscription_billing"]; !present || value != nil {
			t.Fatalf("identity %d subscription_billing = %v (present %v), want null", id, value, present)
		}
	}
}
