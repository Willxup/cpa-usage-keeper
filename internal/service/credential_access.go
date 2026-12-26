package service

import (
	"context"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"

	"gorm.io/plugin/dbresolver"
)

type CredentialAccess = repository.CredentialAccess
type CredentialAccount = repository.CredentialAccount

func CredentialAccountSnapshot(row entities.UsageIdentity) CredentialAccount {
	return repository.CredentialAccountSnapshot(row)
}

type CredentialAccessSummary = repository.CredentialAccessSummary

var ErrCredentialAccessConflict = repository.ErrCredentialAccessConflict

type CredentialAccessProvider interface {
	HasGrantedCredentials(context.Context, int64) (bool, error)
	GrantedQuotaTargets(context.Context, int64, []string) ([]entities.UsageIdentity, error)
	CredentialAccess(context.Context, int64) (CredentialAccess, error)
	CredentialOptions(context.Context) ([]entities.UsageIdentity, error)
	CredentialSummaries(context.Context) (map[int64]CredentialAccessSummary, error)
	ReplaceCredentialAccess(context.Context, int64, CredentialAccess, CredentialAccess, map[int64]CredentialAccount) error
}

func (s *cpaAPIKeyService) HasGrantedCredentials(ctx context.Context, keyID int64) (bool, error) {
	return repository.HasGrantedCredentials(s.db.WithContext(ctx), keyID)
}
func (s *cpaAPIKeyService) GrantedQuotaTargets(ctx context.Context, keyID int64, indexes []string) ([]entities.UsageIdentity, error) {
	return repository.GrantedQuotaTargets(s.db.WithContext(ctx), keyID, indexes)
}

func (s *cpaAPIKeyService) CredentialAccess(ctx context.Context, keyID int64) (CredentialAccess, error) {
	return repository.GetCredentialAccess(s.db.WithContext(ctx), keyID)
}
func (s *cpaAPIKeyService) CredentialOptions(ctx context.Context) ([]entities.UsageIdentity, error) {
	return repository.CredentialOptions(s.db.WithContext(ctx))
}
func (s *cpaAPIKeyService) CredentialSummaries(ctx context.Context) (map[int64]CredentialAccessSummary, error) {
	return repository.CredentialSummaries(s.db.WithContext(ctx))
}
func (s *cpaAPIKeyService) ReplaceCredentialAccess(ctx context.Context, keyID int64, expected, next CredentialAccess, accounts map[int64]CredentialAccount) error {
	return repository.ReplaceCredentialAccess(s.db.WithContext(ctx).Clauses(dbresolver.Write), keyID, expected, next, accounts)
}
