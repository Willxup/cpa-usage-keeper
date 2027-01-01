package api

import (
	"crypto/subtle"
	"net/http"
	"strconv"
	"strings"
	"time"

	"cpa-usage-keeper/internal/auth"
	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/helper"
	"cpa-usage-keeper/internal/oidc"
	"cpa-usage-keeper/internal/service"
	"github.com/gin-gonic/gin"
)

const (
	sessionCookieName         = "cpa_usage_keeper_session"
	embedSessionCookieName    = "cpa_usage_keeper_embed_session"
	authTokenContextKey       = "auth_token"
	authSessionContextKey     = "auth_session"
	authResolvedContextKey    = "auth_resolved_session"
	activeViewerKeyContextKey = "active_viewer_api_key"

	embedHeaderName               = "X-CPA-Usage-Keeper-Embed"
	embedHeaderValueCPAMC         = "cpamc"
	embedSessionHeaderName        = "X-CPA-Usage-Keeper-Embed-Session"
	requestIntentHeaderName       = "X-CPA-Usage-Keeper-Request"
	requestIntentHeaderValueFetch = "fetch"
)

const (
	maxFailedLoginAttempts = 5
	loginAttemptWindow     = time.Minute
	loginAttemptGlobalMax  = 60
	loginAttemptSourceMax  = 4096
)

type AuthConfig struct {
	RankingEnabled       bool
	Enabled              bool
	LoginPassword        string
	SessionTTL           time.Duration
	BasePath             string
	FrameAncestorOrigins []string
	TrustedProxyCIDRs    []string
	OIDC                 *oidc.Client
}

type authHandler struct {
	config            AuthConfig
	sessions          *auth.SessionManager
	cpaAPIKeyProvider service.CPAAPIKeyProvider
	loginAttempts     *auth.LoginAttemptLimiter
}

type loginRequest struct {
	Password string `json:"password"`
}

type apiKeyLoginRequest struct {
	APIKey string `json:"apiKey"`
}

type sessionResponse struct {
	RankingEnabled   bool                   `json:"ranking_enabled"`
	Authenticated    bool                   `json:"authenticated"`
	Role             auth.Role              `json:"role,omitempty"`
	APIKey           *sessionAPIKeyResponse `json:"api_key,omitempty"`
	OIDCLoginEnabled bool                   `json:"oidc_login_enabled"`
}

type sessionAPIKeyResponse struct {
	ID             string `json:"id"`
	DisplayKey     string `json:"display_key"`
	Alias          string `json:"alias,omitempty"`
	HasCredentials bool   `json:"has_credentials"`
}

type loginResponse struct {
	SessionToken string `json:"session_token,omitempty"`
}

type sessionCookieKind string

const (
	sessionCookieKindStandard sessionCookieKind = "standard"
	sessionCookieKindEmbed    sessionCookieKind = "embed"
)

type sessionTokenTransport string

const (
	sessionTokenTransportCookie sessionTokenTransport = "cookie"
	sessionTokenTransportHeader sessionTokenTransport = "header"
)

type resolvedSessionToken struct {
	Token      string
	CookieKind sessionCookieKind
	Source     auth.SessionSource
	Transport  sessionTokenTransport
}

func NewAuthHandler(config AuthConfig, sessions *auth.SessionManager) *authHandler {
	if sessions != nil {
		policy := auth.OIDCSessionPolicy{}
		if config.Enabled && config.OIDC != nil {
			cfg := config.OIDC.Config()
			policy = auth.OIDCSessionPolicy{Enabled: true, Issuer: cfg.Issuer, ClientID: cfg.ClientID, AllowedSubjects: cfg.AllowedSubjects}
		}
		sessions.SetOIDCPolicy(policy)
	}
	return &authHandler{
		config:   config,
		sessions: sessions,
		loginAttempts: auth.NewLoginAttemptLimiter(auth.LoginAttemptLimiterOptions{
			Window:         loginAttemptWindow,
			PerSourceLimit: maxFailedLoginAttempts,
			GlobalLimit:    loginAttemptGlobalMax,
			MaxSources:     loginAttemptSourceMax,
		}),
	}
}

func (h *authHandler) setCPAAPIKeyProvider(provider service.CPAAPIKeyProvider) {
	if h != nil {
		h.cpaAPIKeyProvider = provider
	}
}

func (h *authHandler) registerRoutes(router gin.IRoutes) {
	router.GET("/session", h.getSession)
	router.POST("/login", h.login)
	router.POST("/api-key-login", h.apiKeyLogin)
	router.POST("/logout", h.logout)
	router.POST("/oidc/login", h.oidcLogin)
	router.GET("/oidc/callback", h.oidcCallback)
}

func (h *authHandler) middleware() gin.HandlerFunc {
	return h.roleMiddleware()
}

func (h *authHandler) adminMiddleware() gin.HandlerFunc {
	return h.roleMiddleware(auth.RoleAdmin)
}

func (h *authHandler) apiKeyViewerMiddleware() gin.HandlerFunc {
	return h.roleMiddleware(auth.RoleAPIKeyViewer)
}

func (h *authHandler) adminOrActiveAPIKeyViewerMiddleware() gin.HandlerFunc {
	return h.sessionMiddleware(true, auth.RoleAdmin, auth.RoleAPIKeyViewer)
}

func (h *authHandler) roleMiddleware(allowedRoles ...auth.Role) gin.HandlerFunc {
	return h.sessionMiddleware(false, allowedRoles...)
}

func (h *authHandler) sessionMiddleware(checkViewerKey bool, allowedRoles ...auth.Role) gin.HandlerFunc {
	return func(c *gin.Context) {
		if h == nil || !h.config.Enabled {
			c.Next()
			return
		}
		if h.sessions == nil {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}

		resolved, session, ok := h.resolveValidSession(c)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		if len(allowedRoles) > 0 && !sessionRoleAllowed(session.Role, allowedRoles) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "forbidden"})
			return
		}
		if checkViewerKey && session.Role == auth.RoleAPIKeyViewer {
			if _, ok := h.activeViewerAPIKey(c, resolved, session); !ok {
				c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
				return
			}
		}
		c.Set(authTokenContextKey, resolved.Token)
		c.Set(authSessionContextKey, session)
		c.Set(authResolvedContextKey, resolved)
		h.sessions.Touch(resolved.Token, c.ClientIP())
		c.Next()
	}
}

func (h *authHandler) activeAPIKeyViewerMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if h == nil || !h.config.Enabled {
			c.Next()
			return
		}
		resolvedValue, hasResolved := c.Get(authResolvedContextKey)
		resolved, resolvedOK := resolvedValue.(resolvedSessionToken)
		sessionValue, hasSession := c.Get(authSessionContextKey)
		session, sessionOK := sessionValue.(auth.Session)
		if !hasResolved || !resolvedOK || !hasSession || !sessionOK || session.Role != auth.RoleAPIKeyViewer {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		row, ok := h.activeViewerAPIKey(c, resolved, session)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		c.Set(activeViewerKeyContextKey, row)
		c.Next()
	}
}

func activeAPIKeyViewerContext(c *gin.Context) (auth.Session, entities.CPAAPIKey, bool) {
	if c == nil {
		return auth.Session{}, entities.CPAAPIKey{}, false
	}
	sessionValue, hasSession := c.Get(authSessionContextKey)
	session, sessionOK := sessionValue.(auth.Session)
	keyValue, hasKey := c.Get(activeViewerKeyContextKey)
	key, keyOK := keyValue.(entities.CPAAPIKey)
	if !hasSession || !sessionOK || !hasKey || !keyOK || session.CPAAPIKeyID <= 0 || session.CPAAPIKeyID != key.ID {
		return auth.Session{}, entities.CPAAPIKey{}, false
	}
	return session, key, true
}

func sessionRoleAllowed(role auth.Role, allowedRoles []auth.Role) bool {
	for _, allowed := range allowedRoles {
		if role == allowed {
			return true
		}
	}
	return false
}

func sessionMatchesResolvedSource(session auth.Session, resolved resolvedSessionToken) bool {
	if resolved.CookieKind == sessionCookieKindEmbed {
		return session.Source == auth.SessionSourceEmbed
	}
	return resolved.CookieKind == sessionCookieKindStandard && resolved.Transport == sessionTokenTransportCookie && (session.Source == auth.SessionSourceStandard || session.Source == auth.SessionSourceOIDC)
}

func (h *authHandler) resolveValidSession(c *gin.Context) (resolvedSessionToken, auth.Session, bool) {
	for _, resolved := range resolveSessionTokenCandidates(c) {
		if resolved.Token == "" {
			continue
		}
		session, ok := h.sessions.Get(resolved.Token)
		if !ok {
			h.deleteSession(resolved.Token)
			if resolved.Transport == sessionTokenTransportCookie {
				clearSessionCookie(c, h.config.BasePath, resolved.CookieKind)
			}
			continue
		}
		if !sessionMatchesResolvedSource(session, resolved) {
			if resolved.Transport == sessionTokenTransportCookie {
				clearSessionCookie(c, h.config.BasePath, resolved.CookieKind)
			}
			continue
		}
		return resolved, session, true
	}
	return resolveSessionToken(c), auth.Session{}, false
}

func (h *authHandler) getSession(c *gin.Context) {
	setNoStoreHeaders(c)
	response := sessionResponse{
		RankingEnabled:   h != nil && h.config.RankingEnabled,
		OIDCLoginEnabled: h != nil && h.config.Enabled && h.config.OIDC != nil && !isOIDCEmbedRequest(c),
	}
	if h == nil || !h.config.Enabled {
		response.Authenticated, response.Role = true, auth.RoleAdmin
		c.JSON(http.StatusOK, response)
		return
	}
	if h.sessions == nil {
		c.JSON(http.StatusOK, response)
		return
	}

	resolved, session, ok := h.resolveValidSession(c)
	if !ok {
		c.JSON(http.StatusOK, response)
		return
	}
	if session.Role == auth.RoleAPIKeyViewer {
		row, ok := h.activeViewerAPIKey(c, resolved, session)
		if !ok {
			c.JSON(http.StatusOK, response)
			return
		}
		var hasCredentials bool
		if access, ok := h.cpaAPIKeyProvider.(service.CredentialAccessProvider); ok {
			var err error
			hasCredentials, err = access.HasGrantedCredentials(c.Request.Context(), row.ID)
			if err != nil {
				writeInternalError(c, "check credential grants failed", err)
				return
			}
		}
		response.APIKey = &sessionAPIKeyResponse{
			HasCredentials: hasCredentials,
			ID:             strconv.FormatInt(row.ID, 10),
			DisplayKey:     helper.CPAAPIKeyMaskedDisplayKey(row),
			Alias:          row.KeyAlias,
		}
	}
	response.Authenticated, response.Role = true, session.Role
	c.JSON(http.StatusOK, response)
}

func (h *authHandler) login(c *gin.Context) {
	if h == nil || !h.config.Enabled {
		c.Status(http.StatusNoContent)
		return
	}
	if h.sessions == nil {
		writeInternalError(c, "session manager is not configured", nil)
		return
	}
	clientKey := loginClientKey(c)
	if !h.allowLoginAttempt(c, clientKey) {
		return
	}

	var request loginRequest
	if err := c.ShouldBindJSON(&request); err != nil {
		if isRequestEntityTooLarge(err) {
			writeRequestEntityTooLarge(c)
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	passwordMatches := subtle.ConstantTimeCompare([]byte(request.Password), []byte(h.config.LoginPassword)) == 1
	if !passwordMatches {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid password"})
		return
	}
	h.loginAttempts.Reset(clientKey)

	resolved := resolveSessionToken(c)
	token, expiresAt, err := h.sessions.CreateWithSourceAndMetadata(resolved.Source, sessionClientMetadata(c))
	if err != nil {
		writeInternalError(c, "create auth session failed", err)
		return
	}

	setSessionCookie(c, h.config.BasePath, resolved.CookieKind, token, expiresAt)
	writeLoginSuccess(c, resolved, token)
}

func (h *authHandler) apiKeyLogin(c *gin.Context) {
	if h == nil || !h.config.Enabled {
		c.Status(http.StatusNoContent)
		return
	}
	if h.sessions == nil || h.cpaAPIKeyProvider == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid credentials"})
		return
	}
	clientKey := loginClientKey(c)
	if !h.allowLoginAttempt(c, clientKey) {
		return
	}
	var request apiKeyLoginRequest
	if err := c.ShouldBindJSON(&request); err != nil {
		if isRequestEntityTooLarge(err) {
			writeRequestEntityTooLarge(c)
			return
		}
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid credentials"})
		return
	}
	row, err := h.cpaAPIKeyProvider.FindActiveCPAAPIKeyByValue(c.Request.Context(), request.APIKey)
	if err != nil || row.SourceType == entities.CPAAPIKeySourcePlugin {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "invalid credentials"})
		return
	}
	h.loginAttempts.Reset(clientKey)
	resolved := resolveSessionToken(c)
	token, expiresAt, err := h.sessions.CreateAPIKeyViewerWithSourceAndMetadata(row.ID, resolved.Source, sessionClientMetadata(c))
	if err != nil {
		writeInternalError(c, "create api key viewer session failed", err)
		return
	}
	setSessionCookie(c, h.config.BasePath, resolved.CookieKind, token, expiresAt)
	writeLoginSuccess(c, resolved, token)
}

func (h *authHandler) activeViewerAPIKey(c *gin.Context, resolved resolvedSessionToken, session auth.Session) (entities.CPAAPIKey, bool) {
	if h.cpaAPIKeyProvider == nil || session.CPAAPIKeyID <= 0 {
		h.deleteSession(resolved.Token)
		clearSessionCookie(c, h.config.BasePath, resolved.CookieKind)
		return entities.CPAAPIKey{}, false
	}
	row, err := h.cpaAPIKeyProvider.FindActiveCPAAPIKeyByID(c.Request.Context(), session.CPAAPIKeyID)
	if err != nil || row.SourceType == entities.CPAAPIKeySourcePlugin {
		h.deleteSession(resolved.Token)
		clearSessionCookie(c, h.config.BasePath, resolved.CookieKind)
		return entities.CPAAPIKey{}, false
	}
	return row, true
}

func (h *authHandler) logout(c *gin.Context) {
	if h == nil || !h.config.Enabled {
		c.Status(http.StatusNoContent)
		return
	}
	resolved, _, ok := h.resolveValidSession(c)
	if !ok {
		resolved = resolveSessionToken(c)
	}
	if h.sessions != nil {
		h.deleteSession(resolved.Token)
	}
	clearSessionCookie(c, h.config.BasePath, resolved.CookieKind)
	c.Status(http.StatusNoContent)
}

func (h *authHandler) allowLoginAttempt(c *gin.Context, key string) bool {
	allowed, retryAfter := h.loginAttempts.Allow(key)
	return writeLoginAttemptResult(c, allowed, retryAfter)
}

func writeLoginAttemptResult(c *gin.Context, allowed bool, retryAfter time.Duration) bool {
	if allowed {
		return true
	}
	seconds := int64((retryAfter + time.Second - 1) / time.Second)
	if seconds < 1 {
		seconds = 1
	}
	c.Header("Retry-After", strconv.FormatInt(seconds, 10))
	c.JSON(http.StatusTooManyRequests, gin.H{"error": "too many login attempts"})
	return false
}

func (h *authHandler) deleteSession(token string) {
	if h == nil || token == "" {
		return
	}
	if h.sessions != nil {
		h.sessions.Delete(token)
	}
}

func loginClientKey(c *gin.Context) string {
	return c.ClientIP()
}

func sessionClientMetadata(c *gin.Context) auth.SessionClientMetadata {
	return auth.SessionClientMetadata{
		IP:        c.ClientIP(),
		UserAgent: c.Request.UserAgent(),
	}
}

func isCPAMCEmbedRequest(c *gin.Context) bool {
	return strings.EqualFold(strings.TrimSpace(c.GetHeader(embedHeaderName)), embedHeaderValueCPAMC)
}

func resolveSessionToken(c *gin.Context) resolvedSessionToken {
	if candidates := resolveSessionTokenCandidates(c); len(candidates) > 0 {
		return candidates[0]
	}
	if isCPAMCEmbedRequest(c) {
		return resolvedSessionToken{CookieKind: sessionCookieKindEmbed, Source: auth.SessionSourceEmbed, Transport: sessionTokenTransportCookie}
	}
	return resolvedSessionToken{CookieKind: sessionCookieKindStandard, Source: auth.SessionSourceStandard, Transport: sessionTokenTransportCookie}
}

func resolveSessionTokenCandidates(c *gin.Context) []resolvedSessionToken {
	if isCPAMCEmbedRequest(c) {
		var candidates []resolvedSessionToken
		cookieToken, _ := c.Cookie(embedSessionCookieName)
		if cookieToken != "" {
			candidates = append(candidates, resolvedSessionToken{Token: cookieToken, CookieKind: sessionCookieKindEmbed, Source: auth.SessionSourceEmbed, Transport: sessionTokenTransportCookie})
		}
		headerToken := strings.TrimSpace(c.GetHeader(embedSessionHeaderName))
		if headerToken != "" && headerToken != cookieToken {
			candidates = append(candidates, resolvedSessionToken{Token: headerToken, CookieKind: sessionCookieKindEmbed, Source: auth.SessionSourceEmbed, Transport: sessionTokenTransportHeader})
		}
		return candidates
	}
	token, _ := c.Cookie(sessionCookieName)
	if token == "" {
		return nil
	}
	return []resolvedSessionToken{{Token: token, CookieKind: sessionCookieKindStandard, Source: auth.SessionSourceStandard, Transport: sessionTokenTransportCookie}}
}

func writeLoginSuccess(c *gin.Context, resolved resolvedSessionToken, token string) {
	if resolved.Source == auth.SessionSourceEmbed {
		c.JSON(http.StatusOK, loginResponse{SessionToken: token})
		return
	}
	c.Status(http.StatusNoContent)
}

func requiresRequestIntent(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	default:
		return false
	}
}

func requestIntentMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if requiresRequestIntent(c.Request.Method) && c.GetHeader(requestIntentHeaderName) != requestIntentHeaderValueFetch {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "fetch request required"})
			return
		}
		c.Next()
	}
}

func setSessionCookie(c *gin.Context, basePath string, kind sessionCookieKind, token string, expiresAt time.Time) {
	cookie := sessionCookie(basePath, kind)
	if kind == sessionCookieKindStandard {
		cookie.Secure = c.Request.TLS != nil || c.GetHeader("X-Forwarded-Proto") == "https"
	}
	cookie.Value = token
	cookie.Expires = expiresAt
	cookie.MaxAge = int(time.Until(expiresAt).Seconds())
	http.SetCookie(c.Writer, cookie)
}

func sessionCookiePath(basePath string) string {
	if basePath == "" {
		return "/"
	}
	return basePath
}

func clearSessionCookie(c *gin.Context, basePath string, kind sessionCookieKind) {
	cookie := sessionCookie(basePath, kind)
	if kind == sessionCookieKindStandard {
		cookie.Secure = c.Request.TLS != nil || c.GetHeader("X-Forwarded-Proto") == "https"
	}
	cookie.Value = ""
	cookie.Expires = time.Unix(0, 0)
	cookie.MaxAge = -1
	http.SetCookie(c.Writer, cookie)
}

func sessionCookie(basePath string, kind sessionCookieKind) *http.Cookie {
	cookie := &http.Cookie{
		Name:     sessionCookieName,
		Path:     sessionCookiePath(basePath),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	}
	if kind == sessionCookieKindEmbed {
		cookie.Name = embedSessionCookieName
		cookie.Secure = true
		cookie.SameSite = http.SameSiteNoneMode
		cookie.Partitioned = true
		return cookie
	}
	return cookie
}
