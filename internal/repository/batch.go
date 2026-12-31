package repository

import (
	"reflect"
	"strings"
	"sync"

	"gorm.io/gorm/schema"
)

const (
	maxRepositoryInsertBatchSize = 900
	// mattn/go-sqlite3 默认编译上限为 32766；取 16000 兼顾单语句吞吐与跨构建版本余量。
	sqliteVariableLimit = 16000
)

var insertBatchColumnCountCache sync.Map

func insertBatchSize(model any) int {
	columnCount := insertBatchColumnCount(model)
	if columnCount <= 0 {
		return maxRepositoryInsertBatchSize
	}
	batchSize := sqliteVariableLimit / columnCount
	if batchSize <= 0 {
		return 1
	}
	return min(maxRepositoryInsertBatchSize, batchSize)
}

func insertBatchColumnCount(model any) int {
	modelType := reflect.TypeOf(model)
	if modelType == nil {
		return 0
	}
	for modelType.Kind() == reflect.Pointer || modelType.Kind() == reflect.Slice || modelType.Kind() == reflect.Array {
		modelType = modelType.Elem()
	}
	if cached, ok := insertBatchColumnCountCache.Load(modelType); ok {
		return cached.(int)
	}

	parsed, err := schema.Parse(reflect.New(modelType).Interface(), &sync.Map{}, schema.NamingStrategy{})
	if err != nil {
		return 0
	}
	columnCount := 0
	for _, field := range parsed.Fields {
		if field.DBName == "" || field.AutoIncrement {
			continue
		}
		if strings.Contains(field.Tag.Get("gorm"), "->") {
			continue
		}
		columnCount++
	}
	insertBatchColumnCountCache.Store(modelType, columnCount)
	return columnCount
}

// hasCustomGORMCallbacks 检测当前 GORM processor 上是否注册了非内置（非 "gorm:" 前缀）钩子。
// 热路径批量 SQL 仅在无自定义插件/测试回调时绕过 GORM 反射，一旦检测到外部回调则安全回退以保持插件语义完整。
func hasCustomGORMCallbacks(processor any) bool {
	v := reflect.ValueOf(processor)
	if !v.IsValid() || v.Kind() != reflect.Pointer || v.IsNil() {
		return false
	}
	callbacksField := v.Elem().FieldByName("callbacks")
	for i := 0; i < callbacksField.Len(); i++ {
		name := callbacksField.Index(i).Elem().FieldByName("name").String()
		if !strings.HasPrefix(name, "gorm:") {
			return true
		}
	}
	return false
}
