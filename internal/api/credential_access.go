package api

import (
	"errors"
	"net/http"
	"slices"
	"strconv"

	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/service"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type credentialAccessPayload struct {
	IdentityIDs     []string `json:"identityIds"`
	CanViewDetail   *bool    `json:"canViewDetail"`
	CanRefreshQuota *bool    `json:"canRefreshQuota"`
}

type credentialOption struct {
	ID string `json:"id"`
	service.CredentialAccount
	DisplayName string  `json:"displayName"`
	Type        string  `json:"type"`
	FileName    *string `json:"fileName"`
	Disabled    bool    `json:"disabled"`
}

func (p credentialAccessPayload) parse() (service.CredentialAccess, bool) {
	var result service.CredentialAccess
	if p.IdentityIDs == nil || p.CanViewDetail == nil || p.CanRefreshQuota == nil {
		return result, false
	}
	result.CanViewDetail = *p.CanViewDetail
	result.CanRefreshQuota = *p.CanRefreshQuota
	for _, raw := range p.IdentityIDs {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id <= 0 {
			return result, false
		}
		result.IdentityIDs = append(result.IdentityIDs, id)
	}
	slices.Sort(result.IdentityIDs)
	if len(slices.Compact(result.IdentityIDs)) != len(result.IdentityIDs) {
		return result, false
	}
	return result, true
}

func registerCredentialAccessRoutes(router gin.IRoutes, provider service.CredentialAccessProvider) {
	const path = "/usage/api-keys/:id/credential-access"
	handle := func(c *gin.Context) {
		ctx := c.Request.Context()
		keyID, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || keyID <= 0 {
			c.JSON(400, gin.H{"error": "invalid api key id"})
			return
		}
		if c.Request.Method == http.MethodPut {
			var request struct {
				Expected         credentialAccessPayload             `json:"expected"`
				Access           credentialAccessPayload             `json:"access"`
				ExpectedAccounts map[int64]service.CredentialAccount `json:"expectedAccounts"`
			}
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
			if err := c.ShouldBindJSON(&request); err != nil {
				c.JSON(400, gin.H{"error": "invalid request body"})
				return
			}
			old, okOld := request.Expected.parse()
			next, okNext := request.Access.parse()
			if !okOld || !okNext {
				c.JSON(400, gin.H{"error": "invalid credential access"})
				return
			}
			if err := provider.ReplaceCredentialAccess(ctx, keyID, old, next, request.ExpectedAccounts); err != nil {
				writeCredentialAccessError(c, err)
				return
			}
			c.Status(http.StatusNoContent)
			return
		}
		access, err := provider.CredentialAccess(ctx, keyID)
		if err != nil {
			writeCredentialAccessError(c, err)
			return
		}
		rows, err := provider.CredentialOptions(ctx)
		if err != nil {
			writeCredentialAccessError(c, err)
			return
		}
		options := make([]credentialOption, 0, len(rows))
		for _, r := range rows {
			options = append(options, credentialOption{ID: strconv.FormatInt(r.ID, 10), CredentialAccount: service.CredentialAccountSnapshot(r), DisplayName: helper.UsageIdentityDisplayName(r), Type: r.Type, FileName: r.FileName, Disabled: r.Disabled != nil && *r.Disabled})
		}
		payload := credentialAccessPayload{IdentityIDs: make([]string, 0, len(access.IdentityIDs)), CanViewDetail: &access.CanViewDetail, CanRefreshQuota: &access.CanRefreshQuota}
		for _, id := range access.IdentityIDs {
			payload.IdentityIDs = append(payload.IdentityIDs, strconv.FormatInt(id, 10))
		}
		c.JSON(200, gin.H{"access": payload, "options": options})
	}
	router.GET(path, handle)
	router.PUT(path, handle)
}

func writeCredentialAccessError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		c.JSON(404, gin.H{"error": "api key not found"})
	case errors.Is(err, service.ErrCredentialAccessConflict):
		c.JSON(409, gin.H{"error": "credential access changed"})
	default:
		writeInternalError(c, "credential access failed", err)
	}
}
