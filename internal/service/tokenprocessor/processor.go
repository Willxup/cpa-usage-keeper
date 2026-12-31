package tokenprocessor

// Process 是生产 Token 处理的唯一入口；它只编排纯 Token 快照、协议 handler 和最终结果汇总。
func Process(values TokenValues, resolution HandlerResolution) ProcessResult {
	// 生成非负工作值时，clamp action 直接记录原值，clamped 位图保留字段曾经损坏的事实。
	nonNegative, clampActions, clamped := clampTokenValues(values)
	// 包外无法构造私有字段；零值按 strict default 防御，绝不授予 parser contract。
	resolved := resolution
	handler, exists := tokenHandlers[resolved.handlerID]
	if !exists {
		handler = strictPassThroughHandler{}
		resolved.handlerID = HandlerStrictPassThrough
		resolved.evidenceSource = EvidenceDefault
		resolved.evidenceStrength = EvidenceUnknown
	}

	// handler 只看到 Token 快照和不可伪造的证据，不接触数据库、日志或完整 UsageEvent。
	handled := handler.Normalize(normalizationContext{nonNegative: nonNegative, clamped: clamped, resolution: resolved})
	// 所有 handler 都把 authority 交给同一个 final reconciler，禁止各协议私自实现第二份 Total helper。
	tokens, totalActions, totalViolations := reconcileFinalTotal(handled.tokens, handled.authority, clamped, resolved)

	actions := mergeActions(clampActions, handled.actions, totalActions)
	violations := mergeViolations(handled.violations, totalViolations)

	return ProcessResult{Tokens: tokens, Actions: actions, Violations: violations, Outcome: summarizeTokenOutcome(actions, violations)}
}

func mergeActions(clampActions, handlerActions, totalActions []Action) []Action {
	// 常规有效事件三个切片都为空，直接返回 nil 避免零价值分配。
	switch {
	case len(clampActions) == 0 && len(totalActions) == 0:
		return handlerActions
	case len(clampActions) == 0 && len(handlerActions) == 0:
		return totalActions
	case len(handlerActions) == 0 && len(totalActions) == 0:
		return clampActions
	}
	actions := append(clampActions, handlerActions...)
	return append(actions, totalActions...)
}

func mergeViolations(handlerViolations, totalViolations []Violation) []Violation {
	if len(handlerViolations) == 0 {
		return totalViolations
	}
	if len(totalViolations) == 0 {
		return handlerViolations
	}
	return append(handlerViolations, totalViolations...)
}

func clampTokenValues(values TokenValues) (TokenValues, []Action, tokenFieldMask) {
	// 绝大多数事件全部字段非负，按位或检测符号位即可零分配快速返回。
	if (values.InputTokens | values.OutputTokens | values.ReasoningTokens | values.CachedTokens | values.CacheReadTokens | values.CacheCreationTokens | values.TotalTokens) >= 0 {
		return values, nil, 0
	}
	var clamped tokenFieldMask
	var actions []Action
	clamp := func(bit tokenFieldMask, field string, value *int64) {
		if *value >= 0 {
			return
		}
		before := *value
		*value = 0
		clamped |= bit
		actions = append(actions, Action{Code: ActionClampNegativeToken, Field: field, Before: before, After: 0, EvidenceSource: EvidenceDefault, Rule: "non_negative_ingress", outcome: TokenOutcomeCorrected})
	}

	// 七个 Token 字段都必须在任何协议等式前 clamp，避免负值直接进入数据库或安全加法。
	clamp(tokenFieldInput, "input_tokens", &values.InputTokens)
	clamp(tokenFieldOutput, "output_tokens", &values.OutputTokens)
	clamp(tokenFieldReasoning, "reasoning_tokens", &values.ReasoningTokens)
	clamp(tokenFieldCached, "cached_tokens", &values.CachedTokens)
	clamp(tokenFieldCacheRead, "cache_read_tokens", &values.CacheReadTokens)
	clamp(tokenFieldCacheCreation, "cache_creation_tokens", &values.CacheCreationTokens)
	clamp(tokenFieldTotal, "total_tokens", &values.TotalTokens)
	return values, actions, clamped
}

func summarizeTokenOutcome(actions []Action, violations []Violation) TokenOutcome {
	// overflow 是最严重且最明确的算术失败，必须压过其它正常转换 action。
	for _, violation := range violations {
		if violation.Code == ViolationTokenArithmeticOverflow {
			return TokenOutcomeOverflow
		}
	}
	// 任何剩余 violation 都表示已确认冲突但无法唯一修复。
	if len(violations) > 0 {
		return TokenOutcomeAmbiguous
	}
	// 每个 handler 只给自己的 action 标记通用 outcome 影响，公共汇总不认识任何 executor 专属 code。
	actionOutcome := TokenOutcomeValid
	for _, action := range actions {
		if action.outcome == TokenOutcomeCorrected {
			actionOutcome = TokenOutcomeCorrected
			continue
		}
		if action.outcome == TokenOutcomeCompatibility && actionOutcome != TokenOutcomeCorrected {
			actionOutcome = TokenOutcomeCompatibility
			continue
		}
		if action.outcome == TokenOutcomeNormalized && actionOutcome == TokenOutcomeValid {
			actionOutcome = TokenOutcomeNormalized
		}
	}
	if actionOutcome != TokenOutcomeValid {
		return actionOutcome
	}
	// 未标记的未来 action 防御性归为 normalized，避免修改被错误汇总成 valid。
	if len(actions) > 0 {
		return TokenOutcomeNormalized
	}
	return TokenOutcomeValid
}
