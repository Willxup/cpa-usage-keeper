package api

import (
	"errors"
	"io"
	"mime/multipart"
	"net/http"

	"cpa-usage-keeper/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/sirupsen/logrus"
)

func registerUsageEventImportRoute(router gin.IRoutes, importer *service.UsageEventImportService) {
	if importer == nil {
		return
	}
	router.POST("/usage/events/import", func(c *gin.Context) {
		var file multipart.File
		defer func() {
			if file != nil {
				_ = file.Close()
			}
			if form := c.Request.MultipartForm; form != nil {
				_ = form.RemoveAll()
			}
		}()

		result, err := importer.Import(c.Request.Context(), func() (service.UsageEventImportFile, error) {
			var upload service.UsageEventImportFile
			var err error
			upload, file, err = readUsageEventImportRequest(c)
			return upload, err
		})
		if err != nil {
			if !result.Incomplete || c.Request.Context().Err() != nil {
				writeUsageEventImportError(c, err)
				return
			}
			// 部分批次已提交时返回已导入数，弹窗据此提示重新导入并在关闭后刷新列表。
			logrus.WithError(err).WithField("imported_count", result.ImportedCount).Error("import usage events incomplete")
		}
		c.JSON(http.StatusOK, result)
	})
}

func readUsageEventImportRequest(c *gin.Context) (service.UsageEventImportFile, multipart.File, error) {
	var upload service.UsageEventImportFile
	// 整包限制在单文件 32 MiB 上限外预留 64 KiB multipart 封装头尾余量。
	const requestLimit = service.UsageEventImportMaxRequestBytes + (64 << 10)
	request := c.Request
	if request.ContentLength > requestLimit {
		return upload, nil, service.ErrUsageImportFileTooLarge
	}
	request.Body = http.MaxBytesReader(c.Writer, request.Body, requestLimit)
	parseErr := request.ParseMultipartForm(requestLimit)
	// multipart 解析在最终边界停止，仍检查尾部是否让整个请求体超过限制。
	_, bodyErr := io.Copy(io.Discard, request.Body)
	var sizeErr *http.MaxBytesError
	if errors.As(parseErr, &sizeErr) || errors.As(bodyErr, &sizeErr) {
		return upload, nil, service.ErrUsageImportFileTooLarge
	}
	if parseErr != nil || bodyErr != nil {
		return upload, nil, service.ErrUsageImportInvalidFile
	}

	form := request.MultipartForm
	files := form.File["file"]
	if len(files) != 1 {
		return upload, nil, service.ErrUsageImportInvalidFile
	}
	if files[0].Size > service.UsageEventImportMaxRequestBytes {
		return upload, nil, service.ErrUsageImportFileTooLarge
	}
	file, err := files[0].Open()
	if err != nil {
		return upload, nil, err
	}
	upload.Name = files[0].Filename
	upload.Reader = file
	upload.Size = files[0].Size
	if values := form.Value["identity_id"]; len(values) != 0 {
		upload.IdentityID = values[0]
	}
	if values := form.Value["api_key_id"]; len(values) != 0 {
		upload.APIKeyID = values[0]
	}
	return upload, file, nil
}

func writeUsageEventImportError(c *gin.Context, err error) {
	status, code := http.StatusBadRequest, ""
	var publicErr error
	switch {
	case errors.Is(err, service.ErrUsageImportInvalidFile):
		code, publicErr = "invalid_file", service.ErrUsageImportInvalidFile
	case errors.Is(err, service.ErrUsageImportMissingHeaders):
		code, publicErr = "missing_headers", service.ErrUsageImportMissingHeaders
	case errors.Is(err, service.ErrUsageImportInvalidTarget):
		code, publicErr = "invalid_target", service.ErrUsageImportInvalidTarget
	case errors.Is(err, service.ErrUsageImportRowLimit):
		code, publicErr = "row_limit_exceeded", service.ErrUsageImportRowLimit
	case errors.Is(err, service.ErrUsageImportFileTooLarge):
		status, code, publicErr = http.StatusRequestEntityTooLarge, "file_too_large", service.ErrUsageImportFileTooLarge
	case errors.Is(err, service.ErrImportBusy):
		status, code, publicErr = http.StatusConflict, "import_busy", service.ErrImportBusy
	case errors.Is(err, service.ErrCostsBusy):
		status, code, publicErr = http.StatusServiceUnavailable, "costs_busy", service.ErrCostsBusy
	default:
		writeInternalError(c, "import usage events failed", err)
		return
	}
	c.JSON(status, gin.H{"code": code, "error": publicErr.Error()})
}
