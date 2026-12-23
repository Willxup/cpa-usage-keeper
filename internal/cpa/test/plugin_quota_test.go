package cpa_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"cpa-usage-keeper/internal/cpa"
)

func TestFetchPluginQuota(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Method != "POST" || r.URL.Path != "/v8/management/plugins/omc-zcode-oauth/quota" || r.Header.Get("Authorization") != "Bearer test" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL)
		}
		switch string(body) {
		case `{"auth_index":"z"}`:
			io.WriteString(w, `{"subscription":{"plan":"Coding Pro","tierName":"Coding Plan"},"groups":[{"buckets":[{"window":"5h","remainingFraction":0}]}]}`)
		case `{"auth_index":"denied"}`:
			w.WriteHeader(401)
		default:
			t.Errorf("unexpected body: %s", body)
		}
	}))
	defer srv.Close()
	client := cpa.NewClient(srv.URL, "test", time.Second, false)
	out, err := client.FetchPluginQuota(t.Context(), "zcode", " z ")
	if err != nil || out.Subscription.TierName != "Coding Plan" || *out.Groups[0].Buckets[0].RemainingFraction != 0 {
		t.Fatalf("quota: %+v, %v", out, err)
	}
	if res, err := client.FetchPluginQuota(t.Context(), "zcode", "denied"); err == nil || res.StatusCode != 401 {
		t.Fatalf("management auth: %+v, %v", res, err)
	}
	if res, err := client.FetchPluginQuota(t.Context(), "../other", "z"); err == nil || res != nil {
		t.Fatal("accepted arbitrary plugin")
	}
}
