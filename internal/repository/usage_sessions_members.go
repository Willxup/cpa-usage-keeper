package repository

import (
	"database/sql"
	"fmt"
	"sort"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository/dto"
	"gorm.io/gorm"
)

const usageSessionSelectBatchSize = 400

type usageSessionKey struct{ api, session string }
type usageSessionEdge struct {
	SessionID       string
	ParentSessionID string
}

// ResolveUsageSessionMembership 只在时间窗口选根，再从根向下读取本表所有保留关系。
// NULL 父关系已由入库/迁移规范化，不把孤立子节点伪装成根。
func ResolveUsageSessionMembership(db *gorm.DB, filter dto.UsageSessionQuery) ([]dto.UsageSessionMembers, error) {
	if db == nil {
		return nil, fmt.Errorf("database is nil")
	}
	candidates := make(map[usageSessionKey]bool)
	for _, read := range usageEventTimeReads(filter.StartTime, filter.EndTime, !filter.EndExclusive) {
		q := read.query(db.Model(&entities.UsageEvent{})).Where("id <= ? AND session_id <> '' AND parent_session_id IS NULL", filter.UpperEventID)
		if filter.APIGroupKey != "" {
			q = q.Where("api_group_key = ?", filter.APIGroupKey)
		}
		if err := collectUsageSessionRoots(q, read, candidates); err != nil {
			return nil, fmt.Errorf("select session roots: %w", err)
		}
	}
	byAPI := make(map[string][]string)
	for key := range candidates {
		byAPI[key.api] = append(byAPI[key.api], key.session)
	}
	// 根在窗口内有无父记录还不够：同一身份任一保留记录有父关系就不能作为根。
	for api, ids := range byAPI {
		edges, err := usageSessionParents(db, api, ids, filter.UpperEventID)
		if err != nil {
			return nil, err
		}
		for _, edge := range edges {
			delete(candidates, usageSessionKey{api, edge.SessionID})
		}
	}
	keys := make([]usageSessionKey, 0, len(candidates))
	for key := range candidates {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].api != keys[j].api {
			return keys[i].api < keys[j].api
		}
		return keys[i].session < keys[j].session
	})
	result := make([]dto.UsageSessionMembers, len(keys))
	owners := make(map[usageSessionKey]int)
	frontiers := make(map[string][]string)
	for i, key := range keys {
		result[i] = dto.UsageSessionMembers{APIGroupKey: key.api, RootSessionID: key.session, SessionIDs: []string{key.session}}
		owners[key] = i
		frontiers[key.api] = append(frontiers[key.api], key.session)
	}
	for len(frontiers) > 0 {
		next := make(map[string][]string)
		for api, parents := range frontiers {
			for from := 0; from < len(parents); from += usageSessionSelectBatchSize {
				to := min(from+usageSessionSelectBatchSize, len(parents))
				var edges []usageSessionEdge
				if err := db.Model(&entities.UsageEvent{}).Select("DISTINCT session_id, parent_session_id").Where("api_group_key = ? AND parent_session_id IN ? AND session_id <> '' AND id <= ?", api, parents[from:to], filter.UpperEventID).Scan(&edges).Error; err != nil {
					return nil, fmt.Errorf("load session descendants: %w", err)
				}
				newParents := make(map[string]string)
				for _, edge := range edges {
					owner := owners[usageSessionKey{api, edge.ParentSessionID}]
					key := usageSessionKey{api, edge.SessionID}
					if previous, ok := owners[key]; ok {
						if previous != owner {
							return nil, fmt.Errorf("conflicting root ownership for session %q", edge.SessionID)
						}
						// 已访问节点不再入队；父关系冲突由首次入队的完整父查询检查。
						continue
					}
					owners[key] = owner
					newParents[edge.SessionID] = edge.ParentSessionID
					result[owner].SessionIDs = append(result[owner].SessionIDs, edge.SessionID)
					next[api] = append(next[api], edge.SessionID)
				}
				ids := make([]string, 0, len(newParents))
				for id := range newParents {
					ids = append(ids, id)
				}
				allParents, err := usageSessionParents(db, api, ids, filter.UpperEventID)
				if err != nil {
					return nil, err
				}
				for _, edge := range allParents {
					if edge.ParentSessionID != newParents[edge.SessionID] {
						return nil, fmt.Errorf("conflicting parents for session %q", edge.SessionID)
					}
				}
			}
		}
		frontiers = next
	}
	return result, nil
}

// 按时间段逐行校验候选，只保留去重后的根身份，不把整个窗口的请求读入切片。
func collectUsageSessionRoots(query *gorm.DB, read usageEventTimeRead, candidates map[usageSessionKey]bool) error {
	rows, err := query.Select("api_group_key, session_id, timestamp").Rows()
	if err != nil {
		return err
	}
	defer rows.Close()

	var api sql.NullString
	var session string
	var at time.Time
	for rows.Next() {
		if err := rows.Scan(&api, &session, &at); err != nil {
			return err
		}
		if read.contains(at) {
			candidates[usageSessionKey{api.String, session}] = true
		}
	}
	return rows.Err()
}

func usageSessionParents(db *gorm.DB, api string, ids []string, upperID int64) ([]usageSessionEdge, error) {
	var result []usageSessionEdge
	for from := 0; from < len(ids); from += usageSessionSelectBatchSize {
		var rows []usageSessionEdge
		if err := db.Model(&entities.UsageEvent{}).Select("DISTINCT session_id, parent_session_id").Where("api_group_key = ? AND session_id IN ? AND parent_session_id IS NOT NULL AND id <= ?", api, ids[from:min(from+usageSessionSelectBatchSize, len(ids))], upperID).Scan(&rows).Error; err != nil {
			return nil, fmt.Errorf("load session parents: %w", err)
		}
		result = append(result, rows...)
	}
	return result, nil
}
