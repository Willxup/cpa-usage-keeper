package service

import (
	"archive/zip"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"math"
	"math/big"
	"path"
	"strconv"
	"strings"
	"time"
)

const (
	usageImportXLSXMaxBytes   = 128 << 20
	usageImportXLSXMaxColumns = 16_384
	usageImportXLSXMaxRows    = 1_048_576
)

type usageImportXLSXArchive struct {
	ctx       context.Context
	parts     map[string]*zip.File
	remaining int64
}

type usageImportXLSXReader struct {
	decoder    *xml.Decoder
	shared     []usageImportXLSXText
	dateStyles []bool
	date1904   bool
	row        int
	cells      []usageImportCell
}

func newUsageImportXLSX(ctx context.Context, input io.ReaderAt, size int64) (usageImportNextRow, func() error, error) {
	z, err := zip.NewReader(input, size)
	if err != nil {
		return nil, nil, err
	}
	archive := usageImportXLSXArchive{ctx: ctx, parts: make(map[string]*zip.File), remaining: usageImportXLSXMaxBytes}
	budget := uint64(usageImportXLSXMaxBytes)
	for _, part := range z.File {
		if part.UncompressedSize64 > budget {
			return nil, nil, ErrUsageImportFileTooLarge
		}
		budget -= part.UncompressedSize64
		archive.parts[part.Name] = part
	}

	sheetName, date1904, err := archive.firstSheet()
	if err != nil {
		return nil, nil, err
	}
	reader := usageImportXLSXReader{date1904: date1904}
	var stringsPart struct {
		Strings []usageImportXLSXText `xml:"si"`
	}
	if err := archive.decodeOptional("xl/sharedStrings.xml", "sst", &stringsPart); err != nil {
		return nil, nil, err
	}
	reader.shared = stringsPart.Strings
	reader.dateStyles, err = archive.dateStyles()
	if err != nil {
		return nil, nil, err
	}
	file, decoder, _, err := archive.openXML(sheetName, "worksheet")
	if err != nil {
		return nil, nil, err
	}
	reader.decoder = decoder
	// 只遍历第一张表的 sheetData，其余 XML 读到末尾以校验结构和 ZIP CRC。
	for {
		token, err := decoder.Token()
		if err != nil {
			_ = file.Close()
			return nil, nil, err
		}
		switch token := token.(type) {
		case xml.StartElement:
			if token.Name.Local == "sheetData" {
				return reader.next, file.Close, nil
			}
			if err := decoder.Skip(); err != nil {
				_ = file.Close()
				return nil, nil, err
			}
		case xml.EndElement:
			_ = file.Close()
			return nil, nil, ErrUsageImportInvalidFile
		}
	}
}

func (a *usageImportXLSXArchive) firstSheet() (string, bool, error) {
	var workbook struct {
		Properties struct {
			Date1904 string `xml:"date1904,attr"`
		} `xml:"workbookPr"`
		Sheets []struct {
			ID string `xml:"id,attr"`
		} `xml:"sheets>sheet"`
	}
	if err := a.decodeOptional("xl/workbook.xml", "workbook", &workbook); err != nil {
		return "", false, err
	}
	date1904, _ := strconv.ParseBool(workbook.Properties.Date1904)
	const fallback = "xl/worksheets/sheet1.xml"

	var relationships struct {
		Items []struct {
			ID         string `xml:"Id,attr"`
			Target     string `xml:"Target,attr"`
			TargetMode string `xml:"TargetMode,attr"`
		} `xml:"Relationship"`
	}
	if err := a.decodeOptional("xl/_rels/workbook.xml.rels", "Relationships", &relationships); err != nil {
		return "", false, err
	}
	if len(workbook.Sheets) != 0 && workbook.Sheets[0].ID != "" {
		for _, rel := range relationships.Items {
			if rel.ID != workbook.Sheets[0].ID {
				continue
			}
			if rel.Target == "" || strings.EqualFold(rel.TargetMode, "External") {
				return "", false, ErrUsageImportInvalidFile
			}
			if absolute, ok := strings.CutPrefix(rel.Target, "/"); ok {
				return path.Clean(absolute), date1904, nil
			}
			return path.Join("xl", rel.Target), date1904, nil
		}
	}
	return fallback, date1904, nil
}

func (a *usageImportXLSXArchive) openXML(name, root string) (io.ReadCloser, *xml.Decoder, xml.StartElement, error) {
	part := a.parts[name]
	if part == nil {
		return nil, nil, xml.StartElement{}, ErrUsageImportInvalidFile
	}
	file, err := part.Open()
	if err != nil {
		return nil, nil, xml.StartElement{}, err
	}
	input := &usageImportXLSXBoundedReader{reader: file, archive: a}
	decoder := xml.NewDecoder(usageImportWithoutBOM(input))
	for {
		token, err := decoder.Token()
		if err == nil {
			switch token := token.(type) {
			case xml.StartElement:
				if token.Name.Local == root {
					return file, decoder, token, nil
				}
				err = ErrUsageImportInvalidFile
			case xml.CharData:
				if strings.TrimSpace(string(token)) != "" {
					err = ErrUsageImportInvalidFile
				}
			}
		}
		if err != nil {
			_ = file.Close()
			return nil, nil, xml.StartElement{}, err
		}
	}
}

func (a *usageImportXLSXArchive) decodeOptional(name, root string, output any) error {
	if a.parts[name] == nil {
		return nil
	}
	file, decoder, start, err := a.openXML(name, root)
	if err != nil {
		return err
	}
	defer file.Close()
	if err := decoder.DecodeElement(output, &start); err != nil {
		return err
	}
	return finishUsageImportXLSXXML(decoder)
}

func finishUsageImportXLSXXML(decoder *xml.Decoder) error {
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		switch token := token.(type) {
		case xml.Comment, xml.ProcInst:
		case xml.CharData:
			if strings.TrimSpace(string(token)) != "" {
				return ErrUsageImportInvalidFile
			}
		default:
			return ErrUsageImportInvalidFile
		}
	}
}

type usageImportXLSXBoundedReader struct {
	reader  io.Reader
	archive *usageImportXLSXArchive
}

func (r *usageImportXLSXBoundedReader) Read(buffer []byte) (int, error) {
	if err := r.archive.ctx.Err(); err != nil {
		return 0, err
	}
	remaining := r.archive.remaining
	if remaining < 0 {
		return 0, ErrUsageImportFileTooLarge
	}
	n, err := r.reader.Read(buffer[:min(int64(len(buffer)), remaining+1)])
	r.archive.remaining -= int64(n)
	if r.archive.remaining < 0 {
		return n, ErrUsageImportFileTooLarge
	}
	return n, err
}

// si 和 inlineStr 共用处理逻辑，按顺序拼接富文本，忽略拼音注音。
type usageImportXLSXText string

func (text *usageImportXLSXText) UnmarshalXML(decoder *xml.Decoder, start xml.StartElement) error {
	var result strings.Builder
	for depth := 1; depth > 0; {
		token, err := decoder.Token()
		if err != nil {
			return err
		}
		switch token := token.(type) {
		case xml.StartElement:
			switch token.Name.Local {
			case "t":
				var run string
				if err := decoder.DecodeElement(&run, &token); err != nil {
					return err
				}
				result.WriteString(run)
			case "rPh":
				if err := decoder.Skip(); err != nil {
					return err
				}
			default:
				depth++
			}
		case xml.EndElement:
			depth--
		}
	}
	*text = usageImportXLSXText(strings.TrimSpace(result.String()))
	return nil
}

func (r *usageImportXLSXReader) next() (int, []usageImportCell, error) {
	for {
		token, err := r.decoder.Token()
		if err != nil {
			return 0, nil, err
		}
		switch token := token.(type) {
		case xml.StartElement:
			if token.Name.Local != "row" {
				if err := r.decoder.Skip(); err != nil {
					return 0, nil, err
				}
				continue
			}
			if err := r.readRow(token); err != nil {
				return 0, nil, err
			}
			if len(r.cells) != 0 {
				return r.row, r.cells, nil
			}
		case xml.EndElement:
			if err := r.decoder.Skip(); err != nil {
				return 0, nil, err
			}
			if err := finishUsageImportXLSXXML(r.decoder); err != nil {
				return 0, nil, err
			}
			return 0, nil, io.EOF
		}
	}
}

type usageImportXLSXCell struct {
	Ref    string              `xml:"r,attr"`
	Kind   string              `xml:"t,attr"`
	Style  int                 `xml:"s,attr"`
	Value  string              `xml:"v"`
	Inline usageImportXLSXText `xml:"is"`
}

func (r *usageImportXLSXReader) readRow(start xml.StartElement) error {
	previousRow := r.row
	row := previousRow + 1
	explicitRow := false
	for _, attr := range start.Attr {
		if attr.Name.Local == "r" {
			var err error
			row, err = strconv.Atoi(attr.Value)
			if err != nil || row <= previousRow || row > usageImportXLSXMaxRows {
				return ErrUsageImportInvalidFile
			}
			explicitRow = true
		}
	}

	r.cells = r.cells[:0]
	column := -1
	for {
		token, err := r.decoder.Token()
		if err != nil {
			return err
		}
		switch token := token.(type) {
		case xml.StartElement:
			if token.Name.Local != "c" {
				if err := r.decoder.Skip(); err != nil {
					return err
				}
				continue
			}
			var cell usageImportXLSXCell
			if err := r.decoder.DecodeElement(&cell, &token); err != nil {
				return err
			}
			nextColumn := column + 1
			if cell.Ref != "" {
				refColumn, refRow, err := usageImportXLSXCellRef(cell.Ref)
				if err != nil {
					return err
				}
				if !explicitRow && column == -1 && refRow > previousRow {
					row = refRow
				}
				if refRow != row {
					return ErrUsageImportInvalidFile
				}
				nextColumn = refColumn
			}
			if nextColumn <= column || nextColumn >= usageImportXLSXMaxColumns {
				return ErrUsageImportInvalidFile
			}
			column = nextColumn
			// 公式错误单元格（如 #N/A）不能当作普通文本，标记后由调用方按行跳过。
			if cell.Kind == "e" {
				r.cells = append(r.cells, usageImportCell{column: column, invalid: true})
				continue
			}
			value, err := r.cellText(cell)
			if err != nil {
				return err
			}
			if value != "" {
				r.cells = append(r.cells, usageImportCell{column: column, text: value})
			}
		case xml.EndElement:
			if row > usageImportXLSXMaxRows {
				return ErrUsageImportInvalidFile
			}
			r.row = row
			return nil
		}
	}
}

func usageImportXLSXCellRef(ref string) (int, int, error) {
	column := 0
	i := 0
	for i < len(ref) && ref[i] >= 'A' && ref[i] <= 'Z' {
		column = column*26 + int(ref[i]-'A') + 1
		if column > usageImportXLSXMaxColumns {
			return 0, 0, ErrUsageImportInvalidFile
		}
		i++
	}
	row, err := strconv.Atoi(ref[i:])
	if column == 0 || err != nil || row < 1 || row > usageImportXLSXMaxRows {
		return 0, 0, ErrUsageImportInvalidFile
	}
	return column - 1, row, nil
}

func (r *usageImportXLSXReader) cellText(cell usageImportXLSXCell) (string, error) {
	value := strings.TrimSpace(cell.Value)
	switch cell.Kind {
	case "s":
		if value == "" {
			return "", nil
		}
		sharedIndex, err := strconv.Atoi(value)
		if err != nil || sharedIndex < 0 || sharedIndex >= len(r.shared) {
			return "", ErrUsageImportInvalidFile
		}
		return string(r.shared[sharedIndex]), nil
	case "inlineStr":
		return string(cell.Inline), nil
	case "b":
		switch value {
		case "1":
			return "true", nil
		case "0":
			return "false", nil
		}
	case "", "n":
		if value != "" && cell.Style >= 0 && cell.Style < len(r.dateStyles) && r.dateStyles[cell.Style] {
			return usageImportXLSXDate(value, r.date1904), nil
		}
		return usageImportXLSXNumber(value), nil
	}
	return value, nil
}

// 表格数值可以用小数或科学计数法序列化，用精确数值判断是否能还原为 int64。
func usageImportXLSXNumber(value string) string {
	if len(value) > 64 || !strings.ContainsAny(value, ".eE") {
		return value
	}
	if exponent := strings.IndexAny(value, "eE"); exponent != -1 {
		// 有效 int64 在当前长度内无需更大指数，避免大指数分配不必要的内存。
		if _, err := strconv.ParseInt(value[exponent+1:], 10, 8); err != nil {
			return value
		}
	}
	number, ok := new(big.Rat).SetString(value)
	if ok && number.IsInt() && number.Num().IsInt64() {
		return number.Num().String()
	}
	return value
}

func (a *usageImportXLSXArchive) dateStyles() ([]bool, error) {
	var styles struct {
		Custom []struct {
			ID     int    `xml:"numFmtId,attr"`
			Format string `xml:"formatCode,attr"`
		} `xml:"numFmts>numFmt"`
		Cells []struct {
			ID int `xml:"numFmtId,attr"`
		} `xml:"cellXfs>xf"`
	}
	if err := a.decodeOptional("xl/styles.xml", "styleSheet", &styles); err != nil {
		return nil, err
	}
	customDates := make(map[int]bool, len(styles.Custom))
	for _, format := range styles.Custom {
		customDates[format.ID] = usageImportXLSXDateFormat(format.Format)
	}
	result := make([]bool, len(styles.Cells))
	for i, style := range styles.Cells {
		id := style.ID
		result[i] = (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) ||
			(id >= 50 && id <= 58) || customDates[id]
	}
	return result, nil
}

func usageImportXLSXDateFormat(format string) bool {
	format = strings.ToLower(format)
	for i := 0; i < len(format); i++ {
		switch format[i] {
		case '"':
			for i++; i < len(format) && format[i] != '"'; i++ {
			}
		case '\\', '_', '*':
			i++
		case '[':
			end := strings.IndexByte(format[i+1:], ']')
			if end < 0 {
				return false
			}
			switch format[i+1 : i+1+end] {
			case "h", "hh", "m", "mm", "s", "ss":
				return true
			}
			i += end + 1
		case 'y', 'm', 'd', 'h', 's':
			return true
		}
	}
	return false
}

func usageImportXLSXDate(value string, date1904 bool) string {
	serial, err := strconv.ParseFloat(value, 64)
	if err != nil || math.IsNaN(serial) || serial < 0 || serial >= 2_958_466 {
		return "invalid Excel date"
	}
	days, fraction := math.Modf(serial)
	epoch := time.Date(1899, time.December, 31, 0, 0, 0, 0, time.UTC)
	if date1904 {
		epoch = time.Date(1904, time.January, 1, 0, 0, 0, 0, time.UTC)
	} else if days >= 60 {
		// Excel 1900 日期系统保留了不存在的 1900-02-29。
		days--
	}
	// 先用 UTC 拆出工作簿钟面，再按项目时区解释，防止夏令时切换改变钟面小时；按毫秒四舍五入消除浮点尾差。
	ms := time.Duration(math.Round(fraction*float64(24*time.Hour/time.Millisecond))) * time.Millisecond
	wall := epoch.AddDate(0, 0, int(days)).Add(ms)
	local := time.Date(wall.Year(), wall.Month(), wall.Day(), wall.Hour(), wall.Minute(), wall.Second(), wall.Nanosecond(), time.Local)
	if wall.Year() > 9999 {
		return "invalid Excel date"
	}
	return local.Format(time.RFC3339Nano)
}
