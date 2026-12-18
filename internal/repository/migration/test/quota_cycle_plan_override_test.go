package test

import (
	"testing"

	"cpa-usage-keeper/internal/entities"
)

func TestQuotaCyclePlanOverrideMigration(t *testing.T) {
	const version = "20261214_quota_cycle_plan_override"
	db := openUnmigratedTestDatabase(t)
	for _, query := range []string{
		"CREATE TABLE quota_cycles (id INTEGER PRIMARY KEY, subscription_plan TEXT)",
		"INSERT INTO quota_cycles VALUES (1, 'plus'), (2, NULL)",
	} {
		if err := db.Exec(query).Error; err != nil {
			t.Fatal(err)
		}
	}
	read := func() []entities.QuotaCycle {
		t.Helper()
		var cycles []entities.QuotaCycle
		if err := db.Order("id").Find(&cycles).Error; err != nil || len(cycles) != 2 {
			t.Fatalf("upgraded cycles: %+v, %v", cycles, err)
		}
		return cycles
	}
	runOnlyMigration(t, db, version)
	got := read()
	if got[0].SubscriptionPlan == nil || *got[0].SubscriptionPlan != "plus" || got[1].SubscriptionPlan != nil ||
		got[0].SubscriptionPlanOverride != nil || got[1].SubscriptionPlanOverride != nil {
		t.Fatalf("migration changed existing history: %+v", got)
	}
	if err := db.Exec("UPDATE quota_cycles SET subscription_plan_override = 'free' WHERE id = 1").Error; err != nil {
		t.Fatal(err)
	}
	runOnlyMigration(t, db, version)
	got = read()
	if got[0].SubscriptionPlanOverride == nil || *got[0].SubscriptionPlanOverride != "free" || got[1].SubscriptionPlanOverride != nil {
		t.Fatalf("rerun changed overrides: %+v", got)
	}
}
