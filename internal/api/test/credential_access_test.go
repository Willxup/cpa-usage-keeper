package test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"cpa-usage-keeper/internal/api"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/service"
)

func TestCredentialAccessSettings(t *testing.T) {
	db := openAPITestDatabase(t)
	keys := []entities.CPAAPIKey{{ID: 1, APIKey: "sk-local"}, {ID: 2, APIKey: "ext", SourceType: entities.CPAAPIKeySourcePlugin}}
	if err := db.Create(&keys).Error; err != nil {
		t.Fatal(err)
	}
	files := []entities.UsageIdentity{{ID: 9007199254740993, AuthType: 1, Name: "Visible", Identity: "foo", Type: "codex"}, {ID: 2, AuthType: 2, Name: "Hidden", Identity: "bar"}, {ID: 3, AuthType: 1, Name: "Deleted", Identity: "baz", IsDeleted: true}}
	if err := db.Create(&files).Error; err != nil {
		t.Fatal(err)
	}
	router := api.NewRouter(nil, nil, nil, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{CPAAPIKeys: service.NewCPAAPIKeyService(db)})
	const url = "/api/v1/usage/api-keys/1/credential-access"
	resp := serveAPIGet(router, url)
	if s := resp.Body.String(); resp.Code != 200 || !strings.Contains(s, "Visible") || strings.Contains(s, "Hidden") || strings.Contains(s, "Deleted") || strings.Contains(s, "sk-local") {
		t.Fatal(s)
	}
	if resp := serveAPIGet(router, "/api/v1/usage/api-keys/2/credential-access"); resp.Code != 404 {
		t.Fatal(resp.Code)
	}
	const set = `{"expected":{"identityIds":[],"canViewDetail":false,"canRefreshQuota":false},"access":{"identityIds":["9007199254740993"],"canViewDetail":true,"canRefreshQuota":false},"expectedAccounts":{"9007199254740993":{"name":"Visible"}}}`
	for _, tc := range []struct {
		body   string
		status int
	}{
		{`{}`, 400}, {`{"expected":{"identityIds":[]},"access":{"identityIds":[]}}`, 400}, {strings.ReplaceAll(set, "9007199254740993", "2"), 409},
		{strings.Replace(set, "expectedAccounts", "missing", 1), 409}, {set, 204}, {set, 409},
	} {
		resp := serveCredentialMutation(router, http.MethodPut, url, tc.body)
		if resp.Code != tc.status {
			t.Errorf("%s: %d %s", tc.body, resp.Code, resp.Body.String())
		}
	}
	resp = serveAPIGet(router, "/api/v1/usage/api-keys/settings")
	if s := resp.Body.String(); resp.Code != 200 || !strings.Contains(s, `"canViewDetail":true`) || !strings.Contains(s, `"canRefreshQuota":false`) || !strings.Contains(s, `"credentialCount":1`) || !strings.Contains(s, `"credentialTypes":["codex"]`) {
		t.Fatal(s)
	}
}

func TestCredentialAccessRejectsReplacedAccountFromOpenDialog(t *testing.T) {
	db := openAPITestDatabase(t)
	if err := db.Create(&entities.CPAAPIKey{ID: 1, APIKey: "local"}).Error; err != nil {
		t.Fatal(err)
	}
	account := "original-account"
	if err := db.Create(&entities.UsageIdentity{ID: 7, Identity: "same-index", AuthType: 1, Name: "team", AccountID: &account}).Error; err != nil {
		t.Fatal(err)
	}
	router := api.NewRouter(nil, nil, nil, nil, api.AuthConfig{}, nil, "", api.OptionalProviders{CPAAPIKeys: service.NewCPAAPIKeyService(db)})
	const url = "/api/v1/usage/api-keys/1/credential-access"
	open := func() string {
		t.Helper()
		resp := serveAPIGet(router, url)
		var dialog struct {
			Options []json.RawMessage `json:"options"`
		}
		if resp.Code != 200 || json.Unmarshal(resp.Body.Bytes(), &dialog) != nil || len(dialog.Options) != 1 || strings.Contains(resp.Body.String(), account) {
			t.Fatal("invalid credential options")
		}
		return fmt.Sprintf(`{"expected":{"identityIds":[],"canViewDetail":false,"canRefreshQuota":false},"access":{"identityIds":["7"],"canViewDetail":true,"canRefreshQuota":true},"expectedAccounts":{"7":%s}}`, dialog.Options[0])
	}
	draft := open()
	for _, field := range []string{"account_id", "name"} {
		if err := db.Model(&entities.UsageIdentity{}).Where("id = 7").Update(field, "replacement").Error; err != nil {
			t.Fatal(err)
		}
		if got := serveCredentialMutation(router, http.MethodPut, url, draft); got.Code != 409 {
			t.Fatalf("stale %s accepted: %d", field, got.Code)
		}
		draft = open()
	}
	if err := db.Model(&entities.UsageIdentity{}).Where("id = 7").Update("alias", "friendly").Error; err != nil {
		t.Fatal(err)
	}
	if got := serveCredentialMutation(router, http.MethodPut, url, draft); got.Code != 204 {
		t.Fatalf("fresh selection rejected after alias change: %d", got.Code)
	}
}
