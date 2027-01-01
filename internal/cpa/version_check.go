package cpa

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const versionCheckTimeout = 3 * time.Second
const versionCheckDrainLimit = 4 * 1024

var cpaReleaseVersion = regexp.MustCompile(`^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

// CheckMinimumVersionWithClient 复用共享 CPA 客户端检查最低版本：
// 优先采用客户端已被动观察到的 X-CPA-VERSION，尚未观察到时再回退单次只读探测。
func CheckMinimumVersionWithClient(ctx context.Context, client *Client) (bool, error) {
	if client == nil {
		return false, nil
	}
	if observed := client.ObservedCPAVersion(); observed != "" {
		return EvaluateMinimumCPAVersion(observed)
	}
	return client.CheckMinimumVersion(ctx)
}

// EvaluateMinimumCPAVersion 按既定发布版本规则判断版本是否满足最低要求。
// 未知/dev/非标准正式版本号返回 (false, nil)，仅明确低于 v8.0.12 的正式版本返回升级提示。
func EvaluateMinimumCPAVersion(version string) (bool, error) {
	parts := cpaReleaseVersion.FindStringSubmatch(strings.TrimSpace(version))
	if parts == nil {
		return false, nil
	}
	var numbers [3]uint64
	for i := range numbers {
		value, err := strconv.ParseUint(parts[i+1], 10, 64)
		if err != nil {
			return false, nil
		}
		numbers[i] = value
	}
	if numbers[0] < 8 || numbers[0] == 8 && numbers[1] == 0 && numbers[2] < 12 {
		return false, fmt.Errorf("CPA %d.%d.%d is below the minimum supported version. Please upgrade CPA to v8.0.12 or later. Keeper will continue running.", numbers[0], numbers[1], numbers[2])
	}
	return true, nil
}

// CheckMinimumVersion 为后台提示读取最低 CPA 版本，不决定 Keeper 是否启动。
// 未知/dev 版本和暂时无法连接返回未验证；仅明确低于要求的正式版本返回升级提示。
func (c *Client) CheckMinimumVersion(ctx context.Context) (bool, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if c == nil || c.baseURL == "" || c.managementKey == "" {
		return false, nil
	}
	probeCtx, cancel := context.WithTimeout(ctx, versionCheckTimeout)
	defer cancel()
	// CPA 8.0.12 保留的轻量只读 debug 接口同样携带版本头，无需枚举凭证。
	// 只发一次请求；不追随重定向，也不读取或输出未预期响应正文，小内容排空后便于连接复用。
	client := *c.httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	probe := func() (string, error) {
		req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, c.baseURL+"/v0/management/debug", nil)
		if err != nil {
			return "", err
		}
		req.Header.Set("Authorization", "Bearer "+c.managementKey)
		resp, err := client.Do(req)
		if err != nil {
			return "", err
		}
		defer func() {
			// 仅在已知响应体很小时快速排空以维持 HTTP/1.1 keep-alive；chunked/未知长度直接关闭，避免慢流阻塞。
			if resp.ContentLength > 0 && resp.ContentLength <= versionCheckDrainLimit {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, resp.ContentLength))
			}
			_ = resp.Body.Close()
		}()
		c.observeCPAVersionHeader(resp.Header)
		return strings.TrimSpace(resp.Header.Get("X-CPA-VERSION")), nil
	}
	version, err := probe()
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	if err != nil {
		return false, nil
	}
	return EvaluateMinimumCPAVersion(version)
}
