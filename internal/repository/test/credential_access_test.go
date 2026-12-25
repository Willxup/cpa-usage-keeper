package test

import (
	"errors"
	"slices"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"gorm.io/gorm"
)

func TestCredentialGrantLifecycle(t *testing.T) {
	db := openTestDatabase(t)
	now := time.Now()
	keys := []entities.CPAAPIKey{{APIKey: "a"}, {APIKey: "b"}, {APIKey: "plugin", SourceType: entities.CPAAPIKeySourcePlugin}}
	if err := db.Create(&keys).Error; err != nil {
		t.Fatal(err)
	}
	const file = entities.UsageIdentityAuthTypeCredential
	rows := []entities.UsageIdentity{{Name: "n", Identity: "x", AuthType: file, Type: "codex"}, {Name: "m", Identity: "y", AuthType: file, Type: "claude"}, {Name: "z", Identity: "x", AuthType: entities.UsageIdentityAuthTypeAIProvider}}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	empty := repository.CredentialAccess{}
	accounts := make(map[int64]repository.CredentialAccount)
	for _, row := range rows {
		accounts[row.ID] = repository.CredentialAccountSnapshot(row)
	}
	first := repository.CredentialAccess{CanViewDetail: true, CanRefreshQuota: true, IdentityIDs: []int64{rows[0].ID}}
	both := repository.CredentialAccess{CanViewDetail: true, CanRefreshQuota: true, IdentityIDs: []int64{rows[0].ID, rows[1].ID}}
	put := func(index int, old, new repository.CredentialAccess, want error) {
		t.Helper()
		if err := repository.ReplaceCredentialAccess(db, keys[index].ID, old, new, accounts); !errors.Is(err, want) {
			t.Fatalf("replace: got %v want %v", err, want)
		}
	}
	check := func(index int, want repository.CredentialAccess) {
		t.Helper()
		got, err := repository.GetCredentialAccess(db, keys[index].ID)
		if err != nil || got.CanViewDetail != want.CanViewDetail || got.CanRefreshQuota != want.CanRefreshQuota || !slices.Equal(got.IdentityIDs, want.IdentityIDs) {
			t.Fatalf("got %v %v want %v", got, err, want)
		}
	}
	check(0, empty)
	put(0, empty, both, nil)
	put(1, empty, first, nil)
	put(2, empty, both, gorm.ErrRecordNotFound)
	put(0, empty, first, repository.ErrCredentialAccessConflict)
	put(0, repository.CredentialAccess{IdentityIDs: both.IdentityIDs}, first, repository.ErrCredentialAccessConflict)
	put(0, both, repository.CredentialAccess{IdentityIDs: []int64{rows[2].ID}}, repository.ErrCredentialAccessConflict)
	check(0, both)
	// 模拟关联替换成功、权限字段写入失败，旧设置必须随事务恢复。
	if err := db.Exec(`CREATE TRIGGER fail_key_access BEFORE UPDATE OF can_refresh_quota ON cpa_api_keys BEGIN SELECT RAISE(ABORT, 'permissions unavailable'); END`).Error; err != nil {
		t.Fatal(err)
	}
	if err := repository.ReplaceCredentialAccess(db, keys[0].ID, both, empty, nil); err == nil {
		t.Fatal("expected rollback")
	}
	check(0, both)
	if err := db.Exec(`DROP TRIGGER fail_key_access`).Error; err != nil {
		t.Fatal(err)
	}
	summary, err := repository.CredentialSummaries(db)
	if err != nil || summary[keys[0].ID].Count != 2 || len(summary[keys[0].ID].Types) != 2 {
		t.Fatalf("summaries: %v, %v", summary, err)
	}
	syncFiles := func(items []entities.UsageIdentity) {
		t.Helper()
		if err := repository.ReplaceUsageIdentitiesForAuthType(t.Context(), db, items, file, now); err != nil {
			t.Fatal(err)
		}
	}
	rows[0].Disabled = new(bool)
	*rows[0].Disabled = true
	syncFiles(rows[:2])
	check(0, both)
	syncFiles(rows[:1])
	syncFiles(rows[:2])
	check(0, first)
	rows[0].Name = "another"
	syncFiles(rows[:2])
	check(0, empty)
	check(1, empty)
	put(0, empty, both, repository.ErrCredentialAccessConflict)
	check(0, empty)
	accounts[rows[0].ID] = repository.CredentialAccountSnapshot(rows[0])
	put(0, empty, first, nil)
	put(1, empty, both, nil)
	for _, values := range [][]string{{"b"}, {"a", "b"}} {
		if err := repository.SyncCPAAPIKeys(db, values, now); err != nil {
			t.Fatal(err)
		}
	}
	check(0, empty)
	check(1, both)
	put(1, both, repository.CredentialAccess{CanRefreshQuota: true, CanViewDetail: true}, nil)
	check(1, empty)
}
