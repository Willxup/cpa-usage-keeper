package test

import (
	"testing"

	"cpa-usage-keeper/internal/entities"
)

func TestKeyCredentialUpgradeDoesNotGrantNewAccess(t *testing.T) {
	db := openUnmigratedTestDatabase(t)
	for _, stmt := range []string{
		`CREATE TABLE cpa_api_keys (id INTEGER PRIMARY KEY, key_alias TEXT)`,
		`INSERT INTO cpa_api_keys VALUES (1,'existing')`,
	} {
		if err := db.Exec(stmt).Error; err != nil {
			t.Fatal(err)
		}
	}
	runOnlyMigration(t, db, "20261214_key_credential_grants")
	var count int64
	if err := db.Model(&entities.CPAAPIKeyIdentity{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("grants: %d %v", count, err)
	}
	if !db.Migrator().HasIndex(&entities.CPAAPIKeyIdentity{}, "UsageIdentityID") {
		t.Fatal("missing reverse lookup index")
	}
	grant := entities.CPAAPIKeyIdentity{CPAAPIKeyID: 1, UsageIdentityID: 2}
	if err := db.Create(&grant).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&grant).Error; err == nil {
		t.Fatal("duplicate grant was accepted")
	}
	runOnlyMigration(t, db, "20261214_key_credential_permissions")
	if err := db.Raw(`SELECT COUNT(*) FROM cpa_api_keys WHERE key_alias='existing' AND can_view_identity_detail=0 AND can_refresh_quota=0`).Scan(&count).Error; err != nil || count != 1 {
		t.Fatalf("permission defaults: %d %v", count, err)
	}
	var stored entities.CPAAPIKeyIdentity
	if err := db.Take(&stored).Error; err != nil || stored != grant {
		t.Fatalf("list grant lost: %v %v", stored, err)
	}
}
