package test

import (
	"context"
	"testing"
	"time"

	"cpa-usage-keeper/internal/cpa/dto/credentials"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/repository/dto"
)

func TestCredentialQuotaPluginFollowsMetadataSnapshot(t *testing.T) {
	ctx := context.Background()
	db := openMetadataTestDatabase(t, "quota-plugin.db")
	fetcher := newMetadataTestFetcher()
	syncer := newMetadataTestSyncer(db, fetcher, time.Now)
	const plugin = "omc-zcode-oauth"
	for _, step := range []struct {
		id        string
		supported *bool
		want      string
	}{{"", nil, ""}, {plugin, new(true), plugin}, {plugin, new(false), ""}, {plugin, nil, plugin}, {"", nil, ""}} {
		fetcher.setCredentials([]credentials.Credential{{AuthIndex: "z", Type: "zcode", Name: "test", QuotaPluginID: step.id, SupportsQuota: step.supported}})
		if err := syncer.SyncMetadata(ctx); err != nil {
			t.Fatal(err)
		}
		identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, db, "z")
		if err != nil {
			t.Fatal(err)
		}
		if id := identity.QuotaPluginID; (id == nil) != (step.want == "") || id != nil && *id != step.want {
			t.Fatalf("unexpected quota capability for %+v: %+v", step, identity)
		}
	}
}

func TestSyncMetadataPreservesSubscriptionUntilCredentialChangesAccount(t *testing.T) {
	ctx := context.Background()
	db := openMetadataTestDatabase(t, "subscription-metadata.db")
	fetcher := newMetadataTestFetcher()
	syncer := newMetadataTestSyncer(db, fetcher, time.Now)
	credential := credentials.Credential{
		AuthIndex: "codex-auth", Name: "old-name", Type: "codex",
		IDToken: &credentials.CredentialIDToken{AccountID: new("old-account"), PlanType: new("plus")},
	}
	sync := func() {
		t.Helper()
		fetcher.setCredentials([]credentials.Credential{credential})
		if err := syncer.SyncMetadata(ctx); err != nil {
			t.Fatal(err)
		}
	}
	sync()
	for _, key := range []string{"account ID", "name"} {
		t.Run(key, func(t *testing.T) {
			identity, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, db, credential.AuthIndex)
			if err != nil {
				t.Fatal(err)
			}
			persist := func() {
				t.Helper()
				subscription := dto.SubscriptionInfo{Provider: "codex", Plan: "pro-20x", TierID: "tier-id", TierName: "tier-name"}
				if err := repository.UpdateUsageIdentitySubscription(ctx, db, identity, subscription, time.Now(), nil); err != nil {
					t.Fatal(err)
				}
			}
			persist()
			credential.Note = new(key)
			sync()
			stored, err := repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, db, credential.AuthIndex)
			if err != nil || stored.SubscriptionPlan == nil || *stored.SubscriptionPlan != "pro-20x" ||
				stored.SubscriptionTierID == nil || *stored.SubscriptionTierID != "tier-id" ||
				stored.SubscriptionTierName == nil || *stored.SubscriptionTierName != "tier-name" {
				t.Fatalf("metadata refresh lost subscription: %+v, err = %v", stored, err)
			}

			if key == "account ID" {
				credential.IDToken.AccountID = new("new-account")
			} else {
				credential.Name = "new-name"
			}
			sync()
			if key == "account ID" {
				// 换号后，旧账号在途的主动刷新不能再次写入旧套餐。
				persist()
			}
			stored, err = repository.GetActiveCredentialUsageIdentityByAuthIndex(ctx, db, credential.AuthIndex)
			if err != nil || stored.ID != identity.ID || stored.SubscriptionPlan != nil ||
				stored.SubscriptionTierID != nil || stored.SubscriptionTierName != nil {
				t.Fatalf("subscription survived an account change: %+v, err = %v", stored, err)
			}
		})
	}
}
