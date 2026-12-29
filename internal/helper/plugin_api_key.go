package helper

import (
	"encoding/json"
	"strings"
)

const pluginAPIKeyPrefix = "plugin:"

// IsPluginAccessProvider 只判断上游插件命名空间，不拆解或改写完整来源。
func IsPluginAccessProvider(provider string) bool {
	return strings.HasPrefix(provider, pluginAPIKeyPrefix) && strings.TrimSpace(strings.TrimPrefix(provider, pluginAPIKeyPrefix)) != ""
}

// PluginAPIKeyGroupKey 使用固定顺序的紧凑 JSON，避免来源与 Principal 中的分隔符歧义。
func PluginAPIKeyGroupKey(provider, apiKey string) string {
	// 绝大多数插件标识和 key 不含需要 JSON 转义的字符；快速拼接与 encoding/json 产出完全一致。
	if isPlainJSONString(provider) && isPlainJSONString(apiKey) {
		var b strings.Builder
		b.Grow(len(pluginAPIKeyPrefix) + 7 + len(provider) + len(apiKey))
		b.WriteString(`plugin:["`)
		b.WriteString(provider)
		b.WriteString(`","`)
		b.WriteString(apiKey)
		b.WriteString(`"]`)
		return b.String()
	}
	encoded, _ := json.Marshal([2]string{provider, apiKey}) // 字符串数组没有不可编码的值。
	return pluginAPIKeyPrefix + string(encoded)
}

func isPlainJSONString(value string) bool {
	for i := 0; i < len(value); i++ {
		c := value[i]
		// 低于 0x20 的控制字符、引号、反斜杠、HTML 转义字符 (<, >, &) 与非 ASCII 字节交由 json.Marshal 处理，
		// 保持与标准库输出逐字节一致（包括 \u003c / \u2028 / \u2029 等）。
		if c < 0x20 || c >= 0x7f || c == '"' || c == '\\' || c == '<' || c == '>' || c == '&' {
			return false
		}
	}
	return true
}

// IsPluginAPIKeyGroupKey 仅供展示边界识别内部编码，不用于重新编码已存事件。
func IsPluginAPIKeyGroupKey(value string) bool {
	if !strings.HasPrefix(value, pluginAPIKeyPrefix+"[") {
		return false
	}
	var identity []string
	return json.Unmarshal([]byte(strings.TrimPrefix(value, pluginAPIKeyPrefix)), &identity) == nil &&
		len(identity) == 2 && IsPluginAccessProvider(identity[0]) && strings.TrimSpace(identity[1]) != ""
}
