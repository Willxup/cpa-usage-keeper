package repository

import (
	"database/sql"
	"fmt"
	"sort"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository/dto"
	"cpa-usage-keeper/internal/timeutil"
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
	members := make(map[string][]string)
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
				for _, edge := range edges {
					owner := owners[usageSessionKey{api, edge.ParentSessionID}]
					key := usageSessionKey{api, edge.SessionID}
					if previous, ok := owners[key]; ok {
						if previous != owner {
							return nil, fmt.Errorf("conflicting root ownership for session %q", edge.SessionID)
						}
						// 已访问节点不再入队；父关系冲突在遍历结束后统一检查。
						continue
					}
					owners[key] = owner
					members[api] = append(members[api], edge.SessionID)
					result[owner].SessionIDs = append(result[owner].SessionIDs, edge.SessionID)
					next[api] = append(next[api], edge.SessionID)
				}
			}
		}
		frontiers = next
	}
	// 同一会话可能先后记录不同父会话（例如客户端按请求头上报父代理）。只要所有父会话都属于
	// 同一个根，归属就是确定的；父会话指向自身、缺失或属于其他根时仍视为冲突。
	for api, ids := range members {
		allParents, err := usageSessionParents(db, api, ids, filter.UpperEventID)
		if err != nil {
			return nil, err
		}
		for _, edge := range allParents {
			owner, ok := owners[usageSessionKey{api, edge.ParentSessionID}]
			if edge.ParentSessionID == edge.SessionID || !ok || owner != owners[usageSessionKey{api, edge.SessionID}] {
				return nil, fmt.Errorf("conflicting parents for session %q", edge.SessionID)
			}
		}
	}
	return result, nil
}

// 偏移稳定时，完整落在窗口内的秒只需返回不同的根身份。边界秒（含 UTC 的 Z
// 与小数秒）及其他偏移的历史记录保留时间逐条校验，不改变 WHERE 的索引范围。
func collectUsageSessionRoots(query *gorm.DB, read usageEventTimeRead, candidates map[usageSessionKey]bool) error {
	if read.suffix != "" {
		// 时区切换附近可能出现重复的本地时间，沿用分段读取和真实时间判断。
		return scanUsageSessionRoots(query, read, candidates)
	}
	const second = "2006-01-02T15:04:05"
	rows, err := query.Select(`DISTINCT api_group_key, session_id,
		CASE WHEN timestamp >= ? AND timestamp < ? AND timestamp LIKE ? THEN NULL ELSE timestamp END`,
		read.start.Add(time.Second).Format(second), read.end.Format(second), "%"+read.start.Format("Z07:00")).Rows()
	if err != nil {
		return err
	}
	defer rows.Close()

	var api, boundary sql.NullString
	var session string
	for rows.Next() {
		if err := rows.Scan(&api, &session, &boundary); err != nil {
			return err
		}
		if boundary.Valid {
			at, err := timeutil.ParseStorageTime(boundary.String)
			if err != nil {
				return err
			}
			if !read.contains(at) {
				continue
			}
		}
		candidates[usageSessionKey{api.String, session}] = true
	}
	return rows.Err()
}

func scanUsageSessionRoots(query *gorm.DB, read usageEventTimeRead, candidates map[usageSessionKey]bool) error {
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
