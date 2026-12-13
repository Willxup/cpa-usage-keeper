package cpa_test

import (
	"cpa-usage-keeper/internal/cpa"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestFetchServerID(t *testing.T) {
	const id = "eebc6910-dca3-44b0-81cf-78d0179f0aaa"
	for _, tc := range []struct {
		value  string
		status int
		want   string
	}{{"EEBC6910-dca3-44B0-81cf-78d0179f0aaa", 200, id}, {"", 200, ""}, {"00000000-0000-0000-0000-000000000000", 200, ""}, {"not-a-uuid", 200, ""}, {id, 404, ""}} {
		t.Run(fmt.Sprint(tc.status, tc.value), func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.URL.Path != "/v8/management/server/server-id" || r.Header.Get("Authorization") != "Bearer test" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
				}
				w.Header().Set("X-CPA-SERVER-ID", id)
				w.WriteHeader(tc.status)
				fmt.Fprintf(w, `{"server-id":%q}`, tc.value)
			}))
			defer srv.Close()
			got, err := cpa.NewClient(srv.URL, "test", time.Second, false).FetchServerID(t.Context())
			if got != tc.want || (err != nil) != (tc.want == "") {
				t.Fatalf("got %q, %v", got, err)
			}
		})
	}
}
