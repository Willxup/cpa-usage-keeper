package test

import (
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository/migration"
)

func TestQuotaCycleMixedPlanMigrationPreservesHistory(t *testing.T) {
	const version = "20261214_quota_cycle_subscription_mixed"
	db := openUnmigratedTestDatabase(t)
	if err := db.Exec("CREATE TABLE quota_cycles (id INTEGER PRIMARY KEY, subscription_plan TEXT)").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("INSERT INTO quota_cycles VALUES (1, NULL), (2, 'plus')").Error; err != nil {
		t.Fatal(err)
	}
	// 先升级到可手动指定的版本并实际写入，再安装自动换档标志。
	const override = "20261214_quota_cycle_plan_override"
	runOnlyMigration(t, db, override)
	if err := db.Table("quota_cycles").Where("id = ?", 2).Update("subscription_plan_override", "team").Error; err != nil {
		t.Fatal(err)
	}
	runOnlyMigration(t, db, version)
	var count int64
	if err := db.Table("quota_cycles").Where("subscription_plan_mixed = ?", false).Count(&count).Error; err != nil || count != 2 {
		t.Fatalf("old rows must start unmixed: count=%d err=%v", count, err)
	}
	if err := db.Table("quota_cycles").Where("id = ?", 2).Update("subscription_plan_mixed", true).Error; err != nil {
		t.Fatal(err)
	}
	runOnlyMigration(t, db, override)
	runOnlyMigration(t, db, version)
	var rows []entities.QuotaCycle
	if err := db.Order("id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0].SubscriptionPlan != nil || rows[0].SubscriptionPlanMixed || rows[0].SubscriptionPlanOverride != nil ||
		rows[1].SubscriptionPlanOverride == nil || *rows[1].SubscriptionPlanOverride != "team" ||
		rows[1].SubscriptionPlan == nil || *rows[1].SubscriptionPlan != "plus" || !rows[1].SubscriptionPlanMixed {
		t.Fatalf("migration replay altered original plans or mixed status: %+v", rows)
	}
}

func TestSubscriptionQuotaMigrationAddsNullableColumnsAndPreservesExistingValues(t *testing.T) {
	const version = "20261211_subscription_quota_fields"
	db := openUnmigratedTestDatabase(t)
	for _, query := range []string{
		"CREATE TABLE usage_identities (id INTEGER PRIMARY KEY, plan_type TEXT)",
		"CREATE TABLE quota_cycles (id INTEGER PRIMARY KEY)",
		"INSERT INTO usage_identities VALUES (1, 'pro')",
		"INSERT INTO quota_cycles VALUES (1)",
	} {
		if err := db.Exec(query).Error; err != nil {
			t.Fatal(err)
		}
	}
	// 只留下本次迁移待执行，确认旧发布流程不会运行它。
	if err := migration.MarkAllAsApplied(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("DELETE FROM schema_migrations WHERE version = ?", version).Error; err != nil {
		t.Fatal(err)
	}
	if err := migration.RunPublished(db); err != nil {
		t.Fatal(err)
	}
	if db.Migrator().HasColumn(&entities.UsageIdentity{}, "SubscriptionPlan") {
		t.Fatal("RunPublished applied a new subscription migration")
	}

	runOnlyMigration(t, db, version)
	var identity entities.UsageIdentity
	var cycle entities.QuotaCycle
	load := func() {
		t.Helper()
		identity, cycle = entities.UsageIdentity{}, entities.QuotaCycle{}
		if err := db.Select("plan_type, subscription_plan, subscription_tier_id, subscription_tier_name").First(&identity, 1).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Select("subscription_plan").First(&cycle, 1).Error; err != nil {
			t.Fatal(err)
		}
	}
	load()
	if identity.PlanType == nil || *identity.PlanType != "pro" || identity.SubscriptionPlan != nil ||
		identity.SubscriptionTierID != nil || identity.SubscriptionTierName != nil || cycle.SubscriptionPlan != nil {
		t.Fatalf("unexpected upgraded identity/cycle: %+v / %+v", identity, cycle)
	}
	if err := db.Exec("UPDATE usage_identities SET subscription_plan = ?, subscription_tier_id = ?, subscription_tier_name = ?", "pro-20x", "tier", "label").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("UPDATE quota_cycles SET subscription_plan = ?", "pro-20x").Error; err != nil {
		t.Fatal(err)
	}
	runOnlyMigration(t, db, version)
	load()
	if identity.SubscriptionPlan == nil || *identity.SubscriptionPlan != "pro-20x" ||
		identity.SubscriptionTierID == nil || *identity.SubscriptionTierID != "tier" ||
		identity.SubscriptionTierName == nil || *identity.SubscriptionTierName != "label" ||
		cycle.SubscriptionPlan == nil || *cycle.SubscriptionPlan != "pro-20x" {
		t.Fatalf("migration rerun lost stored values: %+v / %+v", identity, cycle)
	}
}

func TestSubscriptionQuotaMigrationIdempotentAfterQuotaHistoryRebuild(t *testing.T) {
	const subscriptionVersion = "20261211_subscription_quota_fields"

	t.Run("preserves existing quota_cycles subscription_plan when rebuild already created the column", func(t *testing.T) {
		db := openUnmigratedTestDatabase(t)
		for _, query := range []string{
			"CREATE TABLE usage_identities (id INTEGER PRIMARY KEY, plan_type TEXT)",
			"INSERT INTO usage_identities VALUES (1, 'pro')",
		} {
			if err := db.Exec(query).Error; err != nil {
				t.Fatal(err)
			}
		}

		// 先执行 20260822_rebuild_quota_history：通过当前 entities.QuotaCycle 自动建表，已包含 subscription_plan 列。
		runOnlyMigration(t, db, quotaHistoryRebuildMigrationVersion)
		if !db.Migrator().HasColumn(&entities.QuotaCycle{}, "SubscriptionPlan") {
			t.Fatal("expected quota_cycles.subscription_plan to exist after 20260822_rebuild_quota_history")
		}

		plan := "pro-20x"
		resetAt := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
		seededCycle := entities.QuotaCycle{
			Provider:         "codex",
			AuthIndex:        "codex-auth-1",
			QuotaKey:         "primary",
			WindowSeconds:    604_800,
			ResetAtSource:    entities.QuotaResetAtSourceAbsolute,
			WindowStartedAt:  resetAt.Add(-7 * 24 * time.Hour),
			ResetAt:          resetAt,
			FirstObservedAt:  resetAt.Add(-2 * time.Hour),
			LastObservedAt:   resetAt.Add(-time.Hour),
			SubscriptionPlan: &plan,
		}
		if err := db.Create(&seededCycle).Error; err != nil {
			t.Fatalf("seed quota cycle before subscription migration: %v", err)
		}

		// 再执行 20261211_subscription_quota_fields：quota_cycles 走 HasColumn 幂等跳过，usage_identities 正常补齐新列。
		runOnlyMigration(t, db, subscriptionVersion)

		var identity entities.UsageIdentity
		if err := db.Select("plan_type, subscription_plan, subscription_tier_id, subscription_tier_name").First(&identity, 1).Error; err != nil {
			t.Fatalf("load upgraded identity: %v", err)
		}
		if identity.PlanType == nil || *identity.PlanType != "pro" ||
			identity.SubscriptionPlan != nil || identity.SubscriptionTierID != nil || identity.SubscriptionTierName != nil {
			t.Fatalf("unexpected identity after replay: %+v", identity)
		}

		var reloadedCycle entities.QuotaCycle
		if err := db.Select("id, subscription_plan").First(&reloadedCycle, seededCycle.ID).Error; err != nil {
			t.Fatalf("load seeded quota cycle: %v", err)
		}
		if reloadedCycle.SubscriptionPlan == nil || *reloadedCycle.SubscriptionPlan != plan {
			t.Fatalf("expected quota_cycles.subscription_plan=%q to be preserved, got %+v", plan, reloadedCycle.SubscriptionPlan)
		}
	})

	t.Run("replays rebuild and subscription migrations sequentially in a single Run call", func(t *testing.T) {
		db := openUnmigratedTestDatabase(t)
		for _, query := range []string{
			"CREATE TABLE usage_identities (id INTEGER PRIMARY KEY, plan_type TEXT)",
			"INSERT INTO usage_identities VALUES (1, 'team')",
		} {
			if err := db.Exec(query).Error; err != nil {
				t.Fatal(err)
			}
		}
		if err := migration.MarkAllAsApplied(db); err != nil {
			t.Fatal(err)
		}
		if err := db.Exec(
			"DELETE FROM schema_migrations WHERE version IN (?, ?)",
			quotaHistoryRebuildMigrationVersion,
			subscriptionVersion,
		).Error; err != nil {
			t.Fatal(err)
		}
		if err := migration.Run(db); err != nil {
			t.Fatalf("sequential replay of rebuild then subscription migration failed: %v", err)
		}
		for _, field := range []string{"SubscriptionPlan", "SubscriptionTierID", "SubscriptionTierName"} {
			if !db.Migrator().HasColumn(&entities.UsageIdentity{}, field) {
				t.Fatalf("missing usage_identities.%s after sequential replay", field)
			}
		}
		if !db.Migrator().HasColumn(&entities.QuotaCycle{}, "SubscriptionPlan") {
			t.Fatal("missing quota_cycles.subscription_plan after sequential replay")
		}
		var identity entities.UsageIdentity
		if err := db.Select("plan_type").First(&identity, 1).Error; err != nil {
			t.Fatal(err)
		}
		if identity.PlanType == nil || *identity.PlanType != "team" {
			t.Fatalf("sequential replay altered usage_identities.plan_type: %+v", identity)
		}
	})
}
