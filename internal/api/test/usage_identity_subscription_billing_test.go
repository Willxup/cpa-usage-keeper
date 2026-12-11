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
	request.Header.Set(requestIntentHeaderName, requestIntentHeaderValueFetch)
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

func subscriptionBillingRouterAt(db *gorm.DB, now time.Time) http.Handler {
	provider := service.NewUsageIdentityServiceWithOptions(db, nil, service.UsageIdentityServiceOptions{Now: func() time.Time { return now }})
	return NewRouter(nil, nil, nil, nil, AuthConfig{}, nil, "", OptionalProviders{UsageIdentity: provider})
}

func seedSubscriptionBillingAPIRows(t *testing.T, db *gorm.DB, rows ...entities.UsageIdentity) {
	t.Helper()
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
}

func billingField(t *testing.T, body map[string]any) map[string]any {
	t.Helper()
	billing, ok := body["subscription_billing"].(map[string]any)
	if !ok {
		t.Fatalf("subscription_billing missing: %+v", body)
	}
	return billing
}

func assertResponseTime(t *testing.T, label string, value any, want time.Time) {
	t.Helper()
	text, _ := value.(string)
	got, err := time.Parse(time.RFC3339Nano, text)
	if err != nil || !got.Equal(want) {
		t.Fatalf("%s = %v, want %s", label, value, want.Format(time.RFC3339))
	}
}

func TestSubscriptionBillingPutValidatesAndKeepsRenewalHistory(t *testing.T) {
	db := openAPITestDatabase(t)
	lastRenewedAt := time.Date(2026, 11, 10, 18, 21, 0, 0, time.Local)
	oldEnd := time.Date(2026, 12, 10, 18, 20, 0, 0, time.Local)
	seedSubscriptionBillingAPIRows(t, db,
		entities.UsageIdentity{
			ID: 1, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auth-1", Name: "Billed", Type: "codex",
			SubscriptionBillingAutoRenew: ptrOf(false), SubscriptionBillingInterval: ptrOf("month"), SubscriptionBillingIntervalCount: ptrOf(1),
			SubscriptionBillingAnchorDay: ptrOf(10), SubscriptionBillingPeriodEnd: &oldEnd,
			SubscriptionBillingLastRenewedAt: &lastRenewedAt, SubscriptionBillingLastRenewedBy: ptrOf("manual"),
		},
		entities.UsageIdentity{ID: 2, AuthType: entities.UsageIdentityAuthTypeAIProvider, Identity: "provider-1", Name: "Provider", Type: "openai"},
		entities.UsageIdentity{ID: 3, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auth-3", Name: "Deleted", Type: "codex", IsDeleted: true},
	)
	router := subscriptionBillingRouterAt(db, time.Date(2026, 12, 5, 18, 20, 0, 0, time.Local))
	valid := fmt.Sprintf(`{"auto_renew":true,"interval":"day","interval_count":28,"current_period_end":"2026-12-30 00:00:00","expected_period_end":%q}`, oldEnd.Format(time.RFC3339Nano))

	status, body := readSubscriptionBillingJSON(t, router, http.MethodPut, "/api/v1/usage/identities/1/subscription-billing", valid)
	if status != http.StatusOK {
		t.Fatalf("status %d: %+v", status, body)
	}
	billing := billingField(t, body)
	if billing["auto_renew"] != true || billing["interval"] != "day" || billing["interval_count"] != float64(28) || billing["last_renewed_by"] != "manual" {
		t.Fatalf("unexpected billing after put: %+v", billing)
	}
	assertResponseTime(t, "period end", billing["current_period_end"], time.Date(2026, 12, 30, 0, 0, 0, 0, time.Local))
	assertResponseTime(t, "period start", billing["current_period_start"], time.Date(2026, 12, 2, 0, 0, 0, 0, time.Local))
	// 编辑设置不算续订，上次续订记录保持原值。
	assertResponseTime(t, "last renewed", billing["last_renewed_at"], lastRenewedAt)

	for _, body := range []string{
		`{"auto_renew":false,"interval":"month","interval_count":1}`,
		`{"auto_renew":false,"interval":"week","interval_count":1,"current_period_end":"2026-12-30 00:00:00"}`,
		`{"auto_renew":false,"interval":"month","interval_count":0,"current_period_end":"2026-12-30 00:00:00"}`,
		`{"auto_renew":false,"interval":"month","interval_count":1,"current_period_end":"2026-12-30T00:00:00Z"}`,
	} {
		if status, response := readSubscriptionBillingJSON(t, router, http.MethodPut, "/api/v1/usage/identities/1/subscription-billing", body); status != http.StatusBadRequest {
			t.Fatalf("body %s status = %d (%+v), want 400", body, status, response)
		}
	}
	for _, id := range []int{2, 3} {
		status, response := readSubscriptionBillingJSON(t, router, http.MethodPut, fmt.Sprintf("/api/v1/usage/identities/%d/subscription-billing", id), valid)
		if status != http.StatusConflict || response["code"] != "subscription_billing_unsupported" {
			t.Fatalf("identity %d status = %d (%+v), want unsupported conflict", id, status, response)
		}
	}
	if status, _ := readSubscriptionBillingJSON(t, router, http.MethodPut, "/api/v1/usage/identities/99/subscription-billing", valid); status != http.StatusNotFound {
		t.Fatalf("missing identity status = %d, want 404", status)
	}

	status, body = readSubscriptionBillingJSON(t, router, http.MethodDelete, "/api/v1/usage/identities/1/subscription-billing", "")
	if status != http.StatusOK || body["subscription_billing"] != nil {
		t.Fatalf("delete status = %d, billing = %v", status, body["subscription_billing"])
	}
}

func TestSubscriptionBillingPutKeepsDisplayedAutoRenewal(t *testing.T) {
	db := openAPITestDatabase(t)
	// 库内到期时间已过，读取时响应顺延到 12 月 11 日并显示 11 月 11 日自动续订，库里仍没有续订记录。
	storedEnd := time.Date(2026, 11, 11, 9, 0, 0, 0, time.Local)
	seedSubscriptionBillingAPIRows(t, db, entities.UsageIdentity{
		ID: 1, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auto", Name: "auto", Type: "codex",
		SubscriptionBillingAutoRenew: ptrOf(true), SubscriptionBillingInterval: ptrOf("month"), SubscriptionBillingIntervalCount: ptrOf(1),
		SubscriptionBillingAnchorDay: ptrOf(11), SubscriptionBillingPeriodEnd: &storedEnd,
	})
	router := subscriptionBillingRouterAt(db, time.Date(2026, 12, 5, 18, 20, 0, 0, time.Local))
	status, body := readSubscriptionBillingJSON(t, router, http.MethodGet, "/api/v1/usage/identities/1", "")
	if status != http.StatusOK || billingField(t, body)["last_renewed_by"] != "auto" {
		t.Fatalf("read status %d: %+v", status, body)
	}

	// 只把续订方式改为手动，到期时间沿用页面上看到的顺延结果。
	status, body = readSubscriptionBillingJSON(t, router, http.MethodPut, "/api/v1/usage/identities/1/subscription-billing",
		fmt.Sprintf(`{"auto_renew":false,"interval":"month","interval_count":1,"current_period_end":"2026-12-11 09:00:00","expected_period_end":%q}`,
			time.Date(2026, 12, 11, 9, 0, 0, 0, time.Local).Format(time.RFC3339Nano)))
	if status != http.StatusOK {
		t.Fatalf("put status %d: %+v", status, body)
	}
	billing := billingField(t, body)
	if billing["auto_renew"] != false || billing["last_renewed_by"] != "auto" {
		t.Fatalf("unexpected billing after put: %+v", billing)
	}
	assertResponseTime(t, "last renewed", billing["last_renewed_at"], time.Date(2026, 11, 11, 9, 0, 0, 0, time.Local))
	var stored entities.UsageIdentity
	if err := db.First(&stored, 1).Error; err != nil {
		t.Fatal(err)
	}
	if stored.SubscriptionBillingLastRenewedBy == nil || *stored.SubscriptionBillingLastRenewedBy != "auto" {
		t.Fatalf("stored last renewed by = %v, want auto", stored.SubscriptionBillingLastRenewedBy)
	}
}

func TestSubscriptionBillingPutKeepsMonthEndAnchor(t *testing.T) {
	db := openAPITestDatabase(t)
	// 1 月 31 日起的月付已续到 2 月 28 日，锚点仍是 31 日；另一条是锚点停在 7 日的 7 天周期，到期 12 月 14 日。
	monthEnd := time.Date(2027, 2, 28, 10, 0, 0, 0, time.Local)
	weekly := time.Date(2026, 12, 14, 10, 0, 0, 0, time.Local)
	seedSubscriptionBillingAPIRows(t, db,
		entities.UsageIdentity{
			ID: 1, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "month-end", Name: "month-end", Type: "codex",
			SubscriptionBillingAutoRenew: ptrOf(true), SubscriptionBillingInterval: ptrOf("month"), SubscriptionBillingIntervalCount: ptrOf(1),
			SubscriptionBillingAnchorDay: ptrOf(31), SubscriptionBillingPeriodEnd: &monthEnd,
		},
		entities.UsageIdentity{
			ID: 2, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "weekly", Name: "weekly", Type: "codex",
			SubscriptionBillingAutoRenew: ptrOf(false), SubscriptionBillingInterval: ptrOf("day"), SubscriptionBillingIntervalCount: ptrOf(7),
			SubscriptionBillingAnchorDay: ptrOf(7), SubscriptionBillingPeriodEnd: &weekly,
		},
	)
	router := subscriptionBillingRouterAt(db, time.Date(2026, 12, 6, 9, 0, 0, 0, time.Local))
	put := func(id int, end string, expected time.Time) {
		t.Helper()
		body := fmt.Sprintf(`{"auto_renew":false,"interval":"month","interval_count":1,"current_period_end":%q,"expected_period_end":%q}`, end, expected.Format(time.RFC3339Nano))
		if status, response := readSubscriptionBillingJSON(t, router, http.MethodPut, fmt.Sprintf("/api/v1/usage/identities/%d/subscription-billing", id), body); status != http.StatusOK {
			t.Fatalf("put %d status %d: %+v", id, status, response)
		}
	}
	storedAnchor := func(id int64) int {
		t.Helper()
		var stored entities.UsageIdentity
		if err := db.First(&stored, id).Error; err != nil {
			t.Fatal(err)
		}
		return *stored.SubscriptionBillingAnchorDay
	}

	// 只改续订方式：2 月 28 日仍是锚点 31 日截断后的那天，沿用锚点，之后续订回到 3 月 31 日。
	put(1, "2027-02-28 10:00:00", monthEnd)
	status, body := readSubscriptionBillingJSON(t, router, http.MethodPost, "/api/v1/usage/identities/1/subscription-billing/renew",
		fmt.Sprintf(`{"expected_period_end":%q}`, monthEnd.Format(time.RFC3339Nano)))
	if status != http.StatusOK {
		t.Fatalf("renew status %d: %+v", status, body)
	}
	assertResponseTime(t, "renewed end", billingField(t, body["identity"].(map[string]any))["current_period_end"], time.Date(2027, 3, 31, 10, 0, 0, 0, time.Local))

	// 用户另选的日期不是原锚点截断出的那天时，以新日期的日号为锚点。
	put(1, "2027-03-28 10:00:00", time.Date(2027, 3, 31, 10, 0, 0, 0, time.Local))
	if anchor := storedAnchor(1); anchor != 28 {
		t.Fatalf("picked date anchor = %d, want 28", anchor)
	}
	// 日周期的锚点不随续订更新，改成月付时不沿用旧锚点，以当前到期日的日号为准。
	put(2, "2026-12-14 10:00:00", weekly)
	if anchor := storedAnchor(2); anchor != 14 {
		t.Fatalf("day cycle switched to month anchor = %d, want 14", anchor)
	}
}

func TestSubscriptionBillingPutRejectsStaleExpiry(t *testing.T) {
	db := openAPITestDatabase(t)
	openedEnd := time.Date(2026, 12, 23, 18, 20, 0, 0, time.Local)
	seedSubscriptionBillingAPIRows(t, db, entities.UsageIdentity{
		ID: 1, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "shared", Name: "shared", Type: "codex",
		SubscriptionBillingAutoRenew: ptrOf(false), SubscriptionBillingInterval: ptrOf("month"), SubscriptionBillingIntervalCount: ptrOf(1),
		SubscriptionBillingAnchorDay: ptrOf(23), SubscriptionBillingPeriodEnd: &openedEnd,
	})
	router := subscriptionBillingRouterAt(db, time.Date(2026, 12, 20, 9, 0, 0, 0, time.Local))
	put := func(expected time.Time) (int, map[string]any) {
		return readSubscriptionBillingJSON(t, router, http.MethodPut, "/api/v1/usage/identities/1/subscription-billing",
			fmt.Sprintf(`{"auto_renew":true,"interval":"month","interval_count":1,"current_period_end":"2026-12-23 18:20:00","expected_period_end":%q}`, expected.Format(time.RFC3339Nano)))
	}

	// 管理员 A 打开编辑框后，管理员 B 续订到 1 月 23 日。
	if status, body := readSubscriptionBillingJSON(t, router, http.MethodPost, "/api/v1/usage/identities/1/subscription-billing/renew",
		fmt.Sprintf(`{"expected_period_end":%q}`, openedEnd.Format(time.RFC3339Nano))); status != http.StatusOK {
		t.Fatalf("renew status %d: %+v", status, body)
	}
	// A 按打开时的 12 月 23 日保存：返回冲突，不把 B 的续订改回去。
	if status, body := put(openedEnd); status != http.StatusConflict || body["code"] != "subscription_billing_conflict" {
		t.Fatalf("stale put status = %d (%+v), want conflict", status, body)
	}
	var stored entities.UsageIdentity
	if err := db.First(&stored, 1).Error; err != nil {
		t.Fatal(err)
	}
	if !stored.SubscriptionBillingPeriodEnd.Equal(time.Date(2027, 1, 23, 18, 20, 0, 0, time.Local)) {
		t.Fatalf("stored period end = %v, want the renewal to survive", stored.SubscriptionBillingPeriodEnd)
	}
	// 基于最新到期时间保存时照常写入。
	if status, body := put(time.Date(2027, 1, 23, 18, 20, 0, 0, time.Local)); status != http.StatusOK {
		t.Fatalf("fresh put status %d: %+v", status, body)
	}
	// 他人清除订阅后，基于旧状态的保存同样冲突。
	if status, _ := readSubscriptionBillingJSON(t, router, http.MethodDelete, "/api/v1/usage/identities/1/subscription-billing", ""); status != http.StatusOK {
		t.Fatalf("delete status %d", status)
	}
	if status, _ := put(openedEnd); status != http.StatusConflict {
		t.Fatalf("put after clear status = %d, want conflict", status)
	}

	// 两位管理员都在未设置时打开编辑框：先保存的成功，后保存的草稿基于“未设置”，返回冲突而不覆盖。
	firstTime := `{"auto_renew":false,"interval":"month","interval_count":1,"current_period_end":%q,"expected_period_end":null}`
	if status, body := readSubscriptionBillingJSON(t, router, http.MethodPut, "/api/v1/usage/identities/1/subscription-billing", fmt.Sprintf(firstTime, "2027-01-31 09:00:00")); status != http.StatusOK {
		t.Fatalf("first-time put status %d: %+v", status, body)
	}
	if status, body := readSubscriptionBillingJSON(t, router, http.MethodPut, "/api/v1/usage/identities/1/subscription-billing", fmt.Sprintf(firstTime, "2027-01-10 09:00:00")); status != http.StatusConflict || body["code"] != "subscription_billing_conflict" {
		t.Fatalf("second first-time put status = %d (%+v), want conflict", status, body)
	}
	if err := db.First(&stored, 1).Error; err != nil {
		t.Fatal(err)
	}
	if !stored.SubscriptionBillingPeriodEnd.Equal(time.Date(2027, 1, 31, 9, 0, 0, 0, time.Local)) {
		t.Fatalf("stored period end = %v, want the first save to survive", stored.SubscriptionBillingPeriodEnd)
	}
}

func TestSubscriptionBillingRenewAndUndo(t *testing.T) {
	db := openAPITestDatabase(t)
	activeEnd := time.Date(2026, 12, 23, 18, 20, 0, 0, time.Local)
	expiredEnd := time.Date(2026, 12, 2, 18, 20, 0, 0, time.Local)
	monthly := func(id int64, identity string, autoRenew bool, periodEnd *time.Time) entities.UsageIdentity {
		return entities.UsageIdentity{
			ID: id, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: identity, Name: identity, Type: "codex",
			SubscriptionBillingAutoRenew: ptrOf(autoRenew), SubscriptionBillingInterval: ptrOf("month"), SubscriptionBillingIntervalCount: ptrOf(1),
			SubscriptionBillingAnchorDay: ptrOf(periodEnd.Day()), SubscriptionBillingPeriodEnd: periodEnd,
		}
	}
	autoEnd := activeEnd
	seedSubscriptionBillingAPIRows(t, db,
		monthly(1, "active", false, &activeEnd),
		monthly(2, "expired", false, &expiredEnd),
		monthly(3, "auto", true, &autoEnd),
		entities.UsageIdentity{ID: 4, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "unset", Name: "unset", Type: "codex"},
	)
	now := time.Date(2026, 12, 5, 18, 20, 30, 0, time.Local)
	router := subscriptionBillingRouterAt(db, now)
	renew := func(id int, expected time.Time) (int, map[string]any) {
		return readSubscriptionBillingJSON(t, router, http.MethodPost, fmt.Sprintf("/api/v1/usage/identities/%d/subscription-billing/renew", id),
			fmt.Sprintf(`{"expected_period_end":%q}`, expected.Format(time.RFC3339Nano)))
	}

	status, body := renew(1, activeEnd)
	if status != http.StatusOK {
		t.Fatalf("renew active status %d: %+v", status, body)
	}
	renewed := billingField(t, body["identity"].(map[string]any))
	assertResponseTime(t, "active renewal", renewed["current_period_end"], time.Date(2027, 1, 23, 18, 20, 0, 0, time.Local))
	if renewed["last_renewed_by"] != "manual" {
		t.Fatalf("last renewed by = %v", renewed["last_renewed_by"])
	}
	undo := body["undo"].(map[string]any)
	assertResponseTime(t, "undo period end", undo["current_period_end"], activeEnd)

	// 过期后续订从点击时刻（截断到秒）起算一个周期。
	status, body = renew(2, expiredEnd)
	if status != http.StatusOK {
		t.Fatalf("renew expired status %d: %+v", status, body)
	}
	assertResponseTime(t, "expired renewal", billingField(t, body["identity"].(map[string]any))["current_period_end"], time.Date(2027, 1, 5, 18, 20, 30, 0, time.Local))

	if status, response := renew(1, activeEnd); status != http.StatusConflict || response["code"] != "subscription_billing_conflict" {
		t.Fatalf("stale renew status = %d (%+v), want conflict", status, response)
	}
	if status, response := renew(3, autoEnd); status != http.StatusConflict || response["code"] != "subscription_billing_unsupported" {
		t.Fatalf("auto renew status = %d (%+v), want unsupported", status, response)
	}
	if status, response := renew(4, activeEnd); status != http.StatusConflict || response["code"] != "subscription_billing_conflict" {
		t.Fatalf("unset renew status = %d (%+v), want conflict", status, response)
	}

	undoBody := func(expected time.Time, previous map[string]any) string {
		encoded, err := json.Marshal(map[string]any{"expected_period_end": expected.Format(time.RFC3339Nano), "previous": previous})
		if err != nil {
			t.Fatal(err)
		}
		return string(encoded)
	}
	renewedEnd := time.Date(2027, 1, 23, 18, 20, 0, 0, time.Local)
	invalid := map[string]any{"current_period_end": undo["current_period_end"], "anchor_day": 0, "last_renewed_at": nil, "last_renewed_by": nil}
	if status, _ := readSubscriptionBillingJSON(t, router, http.MethodPost, "/api/v1/usage/identities/1/subscription-billing/undo", undoBody(renewedEnd, invalid)); status != http.StatusBadRequest {
		t.Fatalf("invalid undo status = %d, want 400", status)
	}
	if status, response := readSubscriptionBillingJSON(t, router, http.MethodPost, "/api/v1/usage/identities/1/subscription-billing/undo", undoBody(activeEnd, undo)); status != http.StatusConflict || response["code"] != "subscription_billing_conflict" {
		t.Fatalf("stale undo status = %d (%+v), want conflict", status, response)
	}
	status, body = readSubscriptionBillingJSON(t, router, http.MethodPost, "/api/v1/usage/identities/1/subscription-billing/undo", undoBody(renewedEnd, undo))
	if status != http.StatusOK {
		t.Fatalf("undo status %d: %+v", status, body)
	}
	restored := billingField(t, body)
	assertResponseTime(t, "restored end", restored["current_period_end"], activeEnd)
	if restored["last_renewed_at"] != nil || restored["last_renewed_by"] != nil {
		t.Fatalf("undo must restore empty renewal history: %+v", restored)
	}
}

func TestSubscriptionBillingResponseRollsAutoRenewForward(t *testing.T) {
	db := openAPITestDatabase(t)
	// 自动续订的库内到期时间已过期很久，响应按当前时间即时顺延，但不在普通读取里落库。
	storedEnd := time.Now().In(time.Local).AddDate(0, -3, 0).Truncate(time.Minute)
	seedSubscriptionBillingAPIRows(t, db, entities.UsageIdentity{
		ID: 1, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auto", Name: "auto", Type: "codex",
		SubscriptionBillingAutoRenew: ptrOf(true), SubscriptionBillingInterval: ptrOf("day"), SubscriptionBillingIntervalCount: ptrOf(7),
		SubscriptionBillingAnchorDay: ptrOf(storedEnd.Day()), SubscriptionBillingPeriodEnd: &storedEnd,
	})
	status, body := readSubscriptionBillingJSON(t, subscriptionBillingRouter(db), http.MethodGet, "/api/v1/usage/identities/1", "")
	if status != http.StatusOK {
		t.Fatalf("status %d: %+v", status, body)
	}
	billing := billingField(t, body)
	end, err := time.Parse(time.RFC3339Nano, billing["current_period_end"].(string))
	if err != nil || !end.After(time.Now()) || end.After(time.Now().AddDate(0, 0, 7)) {
		t.Fatalf("auto renewal end = %v (%v), want within the next 7 days", billing["current_period_end"], err)
	}
	if billing["last_renewed_by"] != "auto" {
		t.Fatalf("last renewed by = %v, want auto", billing["last_renewed_by"])
	}
	var stored entities.UsageIdentity
	if err := db.First(&stored, 1).Error; err != nil {
		t.Fatal(err)
	}
	if stored.SubscriptionBillingPeriodEnd == nil || !stored.SubscriptionBillingPeriodEnd.Equal(storedEnd) {
		t.Fatalf("plain reads must not persist the roll-forward: %v", stored.SubscriptionBillingPeriodEnd)
	}
}

func TestSubscriptionBillingResponsesUseServiceClock(t *testing.T) {
	db := openAPITestDatabase(t)
	// 服务时钟远在真实时间之后：响应若改用真实时间就不会顺延，测试结果与运行日期无关。
	storedEnd := time.Date(2031, 1, 10, 8, 0, 0, 0, time.Local)
	seedSubscriptionBillingAPIRows(t, db, entities.UsageIdentity{
		ID: 1, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auto", Name: "auto", Type: "codex",
		SubscriptionBillingAutoRenew: ptrOf(true), SubscriptionBillingInterval: ptrOf("month"), SubscriptionBillingIntervalCount: ptrOf(1),
		SubscriptionBillingAnchorDay: ptrOf(10), SubscriptionBillingPeriodEnd: &storedEnd,
	})
	router := subscriptionBillingRouterAt(db, time.Date(2031, 3, 15, 12, 0, 0, 0, time.Local))
	for _, path := range []string{"/api/v1/usage/identities/1", "/api/v1/usage/identities/page?auth_type=1", "/api/v1/usage/identities"} {
		status, body := readSubscriptionBillingJSON(t, router, http.MethodGet, path, "")
		if status != http.StatusOK {
			t.Fatalf("%s status %d: %+v", path, status, body)
		}
		if identities, ok := body["identities"].([]any); ok {
			body = identities[0].(map[string]any)
		}
		billing := billingField(t, body)
		assertResponseTime(t, path+" period end", billing["current_period_end"], time.Date(2031, 4, 10, 8, 0, 0, 0, time.Local))
		assertResponseTime(t, path+" last renewed", billing["last_renewed_at"], time.Date(2031, 3, 10, 8, 0, 0, 0, time.Local))
	}
}

func TestSubscriptionPeriodEndSortPersistsAutoRenewRollForward(t *testing.T) {
	db := openAPITestDatabase(t)
	storedEnd := time.Date(2026, 8, 31, 8, 0, 0, 0, time.Local)
	seedSubscriptionBillingAPIRows(t, db, entities.UsageIdentity{
		ID: 1, AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "auto", Name: "auto", Type: "codex",
		SubscriptionBillingAutoRenew: ptrOf(true), SubscriptionBillingInterval: ptrOf("month"), SubscriptionBillingIntervalCount: ptrOf(1),
		SubscriptionBillingAnchorDay: ptrOf(31), SubscriptionBillingPeriodEnd: &storedEnd,
	})
	router := subscriptionBillingRouterAt(db, time.Date(2026, 11, 15, 12, 0, 0, 0, time.Local))
	status, body := readSubscriptionBillingJSON(t, router, http.MethodGet, "/api/v1/usage/identities/page?auth_type=1&sort=subscription_period_end", "")
	if status != http.StatusOK {
		t.Fatalf("status %d: %+v", status, body)
	}
	// 按到期时间排序前把自动续订落库顺延，排序使用的库内值与展示一致。
	var stored entities.UsageIdentity
	if err := db.First(&stored, 1).Error; err != nil {
		t.Fatal(err)
	}
	if stored.SubscriptionBillingPeriodEnd == nil || !stored.SubscriptionBillingPeriodEnd.Equal(time.Date(2026, 11, 30, 8, 0, 0, 0, time.Local)) {
		t.Fatalf("stored period end = %v, want 2026-11-30 08:00", stored.SubscriptionBillingPeriodEnd)
	}
	if stored.SubscriptionBillingLastRenewedBy == nil || *stored.SubscriptionBillingLastRenewedBy != "auto" ||
		stored.SubscriptionBillingLastRenewedAt == nil || !stored.SubscriptionBillingLastRenewedAt.Equal(time.Date(2026, 10, 31, 8, 0, 0, 0, time.Local)) {
		t.Fatalf("stored renewal history = %v/%v", stored.SubscriptionBillingLastRenewedAt, stored.SubscriptionBillingLastRenewedBy)
	}
}
