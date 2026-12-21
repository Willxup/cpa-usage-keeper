// Package ranking 对接官方排行榜的注册、公开查询和日快照协议。
package ranking

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	DefaultBaseURL  = "https://ranking.router-for.ai"
	ReportingClient = "keeper"
)

type Client struct {
	base string
	http *http.Client
}

func NewClient(baseURL string) *Client {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	// 不复用 CPA 的 TLS 配置；拒绝跨源跳转，避免泄漏凭据和上报正文。
	return &Client{strings.TrimRight(baseURL, "/"), &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		origin := via[0].URL
		if origin.Scheme != req.URL.Scheme || !strings.EqualFold(origin.Host, req.URL.Host) || len(via) >= 10 {
			return http.ErrUseLastResponse
		}
		return nil
	}}}
}

type HTTPError struct {
	Status     int
	Code       string
	Message    string
	Revision   json.Number
	RetryAfter int
}

func (e *HTTPError) Error() string { return fmt.Sprintf("ranking HTTP %d", e.Status) }
func isBusiness(err error, status int, code string) bool {
	var e *HTTPError
	return errors.As(err, &e) && e.Status == status && e.Code == code
}

type Response struct {
	Body   []byte
	Status int
	Header http.Header
}

func retrySeconds(raw string) int {
	if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
		return n
	}
	if at, err := http.ParseTime(raw); err == nil {
		return max(0, int(time.Until(at).Round(time.Second).Seconds()))
	}
	return 0
}

func (c *Client) request(ctx context.Context, method, path, secret string, body []byte, etag string, accepted ...int) (Response, error) {
	var buf bytes.Buffer
	if len(body) > 4096 {
		w := gzip.NewWriter(&buf)
		if _, err := w.Write(body); err != nil {
			return Response{}, err
		}
		if err := w.Close(); err != nil {
			return Response{}, err
		}
	}
	var reader io.Reader
	if buf.Len() > 0 {
		reader = &buf
	} else if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, reader)
	if err != nil {
		return Response{}, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if buf.Len() > 0 {
		req.Header.Set("Content-Encoding", "gzip")
	}
	if secret != "" {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return Response{}, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return Response{}, err
	}
	for _, s := range accepted {
		if s == resp.StatusCode {
			return Response{data, s, resp.Header}, nil
		}
	}
	e := &HTTPError{Status: resp.StatusCode, RetryAfter: retrySeconds(resp.Header.Get("Retry-After"))}
	// 网关 HTML 或残缺的 JSON 只是传输失败，不能改变席位状态。
	var envelope struct {
		Error struct {
			Code    string
			Message string
		}
		Revision json.Number
	}
	if json.Unmarshal(data, &envelope) == nil && envelope.Error.Code != "" {
		e.Code = envelope.Error.Code
		e.Message = envelope.Error.Message
		e.Revision = envelope.Revision
	}
	return Response{}, e
}

type StartRequest struct {
	ServerID string `json:"server_id"`
	AvatarID string `json:"avatar_id,omitempty"`
}
type StartResponse struct {
	RequestID    string `json:"request_id"`
	AuthorizeURL string `json:"authorize_url"`
}
type Seat struct {
	ClientID    string `json:"client_id"`
	DisplayName string `json:"display_name"`
	AvatarID    string `json:"avatar_id"`
	AvatarURL   string `json:"avatar_url"`
}
type CompleteResponse struct {
	Seat
	Status     int
	RetryAfter int
}

func normalizeGitHubAvatarURL(raw string) string {
	if !utf8.ValidString(raw) || strings.IndexFunc(raw, func(r rune) bool { return r < 0x20 || r == 0x7f }) >= 0 {
		return ""
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 512 || strings.ContainsAny(trimmed, " \\#") {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil || !strings.EqualFold(u.Scheme, "https") || u.User != nil || u.Opaque != "" || u.Fragment != "" {
		return ""
	}
	if !strings.EqualFold(u.Host, "avatars.githubusercontent.com") {
		return ""
	}
	rawPath := u.EscapedPath()
	if !strings.HasPrefix(rawPath, "/") || len(rawPath) <= 1 || rawPath != u.Path {
		return ""
	}
	for _, seg := range strings.Split(u.Path[1:], "/") {
		if seg == "" || seg == "." || seg == ".." {
			return ""
		}
		for i := 0; i < len(seg); i++ {
			c := seg[i]
			if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-') {
				return ""
			}
		}
	}
	for i := 0; i < len(u.RawQuery); i++ {
		c := u.RawQuery[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || strings.ContainsRune("_.~=&%+-", rune(c))) {
			return ""
		}
	}
	out := "https://avatars.githubusercontent.com" + rawPath
	if u.RawQuery != "" {
		out += "?" + u.RawQuery
	}
	if len(out) > 512 {
		return ""
	}
	return out
}

func (c *Client) StartRegistration(ctx context.Context, secret string, start StartRequest) (StartResponse, error) {
	data, err := json.Marshal(start)
	if err != nil {
		return StartResponse{}, err
	}
	res, err := c.request(ctx, "POST", "/v1/clients/register/start", secret, data, "", 200)
	if err != nil {
		return StartResponse{}, err
	}
	var out StartResponse
	if json.Unmarshal(res.Body, &out) != nil || out.RequestID == "" || out.AuthorizeURL == "" {
		return StartResponse{}, errors.New("invalid registration start response")
	}
	return out, nil
}
func (c *Client) CompleteRegistration(ctx context.Context, secret, requestID string) (CompleteResponse, error) {
	data, err := json.Marshal(map[string]string{"request_id": requestID})
	if err != nil {
		return CompleteResponse{}, err
	}
	res, err := c.request(ctx, "POST", "/v1/clients/register/complete", secret, data, "", 200, 201, 202)
	if err != nil {
		return CompleteResponse{}, err
	}
	out := CompleteResponse{Status: res.Status}
	if res.Status == 202 {
		out.RetryAfter = retrySeconds(res.Header.Get("Retry-After"))
		return out, nil
	}
	if json.Unmarshal(res.Body, &out.Seat) != nil || out.ClientID == "" || out.AvatarID == "" {
		return CompleteResponse{}, errors.New("invalid registration receipt")
	}
	out.AvatarURL = normalizeGitHubAvatarURL(out.AvatarURL)
	return out, nil
}
func (c *Client) Withdraw(ctx context.Context, secret string) error {
	_, err := c.request(ctx, "POST", "/v1/clients/withdraw", secret, nil, "", 204)
	return err
}
func (c *Client) PutDailyReport(ctx context.Context, secret, utcDay string, payload []byte) error {
	var sent, ack struct{ Revision string }
	if err := json.Unmarshal(payload, &sent); err != nil {
		return err
	}
	rev, err := strconv.ParseUint(sent.Revision, 10, 63)
	if err != nil {
		return err
	}
	res, err := c.request(ctx, "PUT", "/v1/clients/report/"+utcDay, secret, payload, "", 200)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(res.Body, &ack); err != nil {
		return err
	}
	n, err := strconv.ParseUint(ack.Revision, 10, 63)
	if err != nil || n != rev {
		return errors.New("invalid daily report revision receipt")
	}
	return nil
}
func (c *Client) publicJSON(ctx context.Context, path string) (Response, error) {
	r, err := c.request(ctx, "GET", path, "", nil, "", 200)
	if err == nil && !json.Valid(r.Body) {
		return Response{}, errors.New("invalid ranking JSON response")
	}
	return r, err
}
func (c *Client) FetchLeaderboard(ctx context.Context, board, period string) (Response, error) {
	return c.publicJSON(ctx, "/v1/leaderboards/"+board+"/"+period)
}

// top=all 保留全部活跃模型的时间序列，供前端按展示区间和所选指标汇总、排序。
func (c *Client) fetchModelInsights(ctx context.Context, granularity, etag string) (Response, error) {
	path := "/v1/insights/models?granularity=" + granularity + "&top=all"
	r, err := c.request(ctx, http.MethodGet, path, "", nil, etag, http.StatusOK, http.StatusNotModified)
	if err == nil && r.Status == http.StatusOK && !json.Valid(r.Body) {
		return Response{}, errors.New("invalid ranking insights JSON response")
	}
	return r, err
}

func (c *Client) FetchAvatarCatalog(ctx context.Context) (Response, error) {
	return c.publicJSON(ctx, "/avatars/catalog.json")
}
func (c *Client) FetchAvatarImage(ctx context.Context, relPath, ifNoneMatch string) (Response, error) {
	return c.request(ctx, "GET", "/avatars/"+relPath, "", nil, ifNoneMatch, 200, 304)
}
