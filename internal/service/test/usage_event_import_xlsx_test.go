package test

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"

	"cpa-usage-keeper/internal/entities"
	"cpa-usage-keeper/internal/repository"
	"cpa-usage-keeper/internal/service"
)

func createUsageImportXLSX(t *testing.T, parts map[string]string) string {
	t.Helper()
	var file bytes.Buffer
	w := zip.NewWriter(&file)
	for name, xml := range parts {
		part, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write([]byte(xml)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return file.String()
}

func TestUsageEventImportXLSXFirstSheetAndExcelDates(t *testing.T) {
	for _, tc := range []struct {
		name, date1904, target, serial string
	}{
		{"1900 relative", "0", "worksheets/selected.xml", "45361"},
		{"1904 absolute", "true", "/xl/worksheets/selected.xml", "43899"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := openUsageServiceTestDatabase(t)
			importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
				Now:            func() time.Time { return time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC) },
				PricingCatalog: emptyPricingCatalogForTest(),
			}))
			target := createUsageImportTarget(t, db, &entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "xlsx", Name: "XLSX"}, "sk-xlsx-target")
			result := importUsageEventFile(t, importer, usageImportFile(target, "events.XLSX"), createUsageImportXLSX(t, map[string]string{
				"xl/workbook.xml": fmt.Sprintf(`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <workbookPr date1904="%s"/><sheets><sheet name="first" r:id="rId2"/><sheet name="second" r:id="rId1"/></sheets></workbook>`, tc.date1904),
				"xl/_rels/workbook.xml.rels": fmt.Sprintf(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Target="%s"/></Relationships>`, tc.target),
				"xl/worksheets/sheet1.xml": `<worksheet><sheetData><row><c t="inlineStr"><is><t>ignored sheet</t></is></c></row></sheetData></worksheet>`,
				"xl/sharedStrings.xml": `<sst><si><t> TIMESTAMP </t></si><si><t>mo</t><r><t>del</t></r><rPh><t>ignored</t></rPh></si>
  <si><r><rPr/><t>rich-</t></r><rPh><t>ignored</t></rPh><r><t>model</t></r></si></sst>`,
				"xl/styles.xml": `<styleSheet><numFmts>
    <numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/>
    <numFmt numFmtId="166" formatCode="[Red]0.0&quot; days&quot;"/>
  </numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="22"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>`,
				"xl/worksheets/selected.xml": fmt.Sprintf(`<worksheet><dimension ref="A1:AG10"/><sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c>
    <c r="AA1" t="inlineStr"><is><t>input_tokens</t></is></c><c r="AC1" t="str"><v>output_tokens</v></c>
    <c r="AD1" t="str"><v>failed</v></c><c r="AE1" t="str"><v>status_code</v></c><c r="AG1" t="str"><v>request_id</v></c></row>
  <row r="2"><c r="A2" s="1"><v>%s.5</v></c><c r="C2" t="s"><v>2</v></c>
    <c r="AA2" s="3"><v>1.0E1</v></c><c r="AC2"><v>4</v></c><c r="AD2" t="b"><v>1</v></c>
    <c r="AE2"><v>429</v></c><c r="AG2" t="str"><v>excel-am</v></c></row>
  <row r="5"><c r="A5" t="inlineStr"><is><t>  </t></is></c></row>
  <row r="7"><c r="A7" s="2" t="n"><v>%s.75</v></c><c r="C7" t="inlineStr"><is><r><t>inline</t></r><t>-model</t></is></c>
    <c r="AA7"><v>11</v></c><c r="AC7" t="n"><v>4.0</v></c><c r="AD7" t="b"><v>0</v></c><c r="AG7" t="str"><v>excel-pm</v></c></row>
  <row><c r="A9" s="1"><v>%s</v></c><c r="C9" t="str"><v>missing-output</v></c><c r="AA9"><v>1</v></c></row>
  <row r="10"><c r="A10" s="1"/><c r="B10" t="s"/></row>
  </sheetData><sheetViews/></worksheet>`, tc.serial, tc.serial, tc.serial),
			}))
			if result.TotalRows != 3 || result.ImportedCount != 2 || result.SkippedCount != 1 ||
				!reflect.DeepEqual(result.SkippedRows, []service.UsageEventImportSkippedRow{{Row: 9, Reason: "missing_required"}}) {
				t.Fatalf("unexpected sparse XLSX result: %+v", result)
			}
			first := time.Date(2024, 3, 10, 12, 0, 0, 0, time.Local)
			second := time.Date(2024, 3, 10, 18, 0, 0, 0, time.Local)
			var events []entities.UsageEvent
			if err := db.Order("id").Find(&events).Error; err != nil {
				t.Fatal(err)
			}
			if len(events) != 2 || !events[0].Timestamp.Equal(first) || !events[1].Timestamp.Equal(second) ||
				events[0].Model != "rich-model" || events[1].Model != "inline-model" ||
				events[0].InputTokens != 10 || events[1].InputTokens != 11 || events[0].OutputTokens != 4 || events[1].OutputTokens != 4 ||
				!events[0].Failed || events[1].Failed || events[0].StatusCode == nil || *events[0].StatusCode != 429 {
				t.Fatalf("unexpected XLSX event values: %+v", events)
			}
			csv := fmt.Sprintf(usageImportCSVHeader+",failed,status_code,request_id\n%s,rich-model,10,4,true,429,excel-am\n%s,inline-model,11,4,false,,excel-pm\n",
				first.Format(time.RFC3339Nano), second.Format(time.RFC3339Nano))
			duplicate := importUsageEventFile(t, importer, usageImportFile(target, "same.csv"), csv)
			if duplicate.ImportedCount != 0 || usageImportSkipCounts(duplicate)["duplicate"] != 2 {
				t.Fatalf("same CSV facts should match XLSX: %+v", duplicate)
			}
		})
	}
}

func TestUsageEventImportXLSXDateRoundingAndSubsecondExecutionDedupe(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		Now: func() time.Time { return now }, PricingCatalog: emptyPricingCatalogForTest(),
	}))
	target := createUsageImportTarget(t, db, &entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "xlsx", Name: "XLSX"}, "sk-xlsx-target")

	// 非 1/8 日整点与整秒（01:00:00、08:30:01）的 15 位和 17 位 Excel 序列号均应精确还原并可与 CSV 互导判重。
	wantOneAM := time.Date(2024, 3, 10, 1, 0, 0, 0, time.Local)
	wantMorning := time.Date(2024, 3, 10, 8, 30, 1, 0, time.Local)
	xlsx := createUsageImportXLSX(t, map[string]string{
		"xl/styles.xml": `<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="22"/></cellXfs></styleSheet>`,
		"xl/worksheets/sheet1.xml": `<worksheet><sheetData>
  <row r="1"><c r="A1" t="str"><v>timestamp</v></c><c r="B1" t="str"><v>model</v></c><c r="C1" t="str"><v>input_tokens</v></c><c r="D1" t="str"><v>output_tokens</v></c><c r="E1" t="str"><v>request_id</v></c></row>
  <row r="2"><c r="A2" s="1"><v>45361.0416666667</v></c><c r="B2" t="str"><v>m1</v></c><c r="C2"><v>10</v></c><c r="D2"><v>2</v></c><c r="E2" t="str"><v>serial-15-hour</v></c></row>
  <row r="3"><c r="A3" s="1"><v>45361.041666666664</v></c><c r="B3" t="str"><v>m2</v></c><c r="C3"><v>10</v></c><c r="D3"><v>2</v></c><c r="E3" t="str"><v>serial-17-hour</v></c></row>
  <row r="4"><c r="A4" s="1"><v>45361.3541782407</v></c><c r="B4" t="str"><v>m3</v></c><c r="C4"><v>10</v></c><c r="D4"><v>2</v></c><c r="E4" t="str"><v>serial-15-sec</v></c></row>
  <row r="5"><c r="A5" s="1"><v>45361.35417824074</v></c><c r="B5" t="str"><v>m4</v></c><c r="C5"><v>10</v></c><c r="D5"><v>2</v></c><c r="E5" t="str"><v>serial-17-sec</v></c></row>
</sheetData></worksheet>`,
	})
	result := importUsageEventFile(t, importer, usageImportFile(target, "serials.xlsx"), xlsx)
	if result.TotalRows != 4 || result.ImportedCount != 4 || result.SkippedCount != 0 {
		t.Fatalf("unexpected serial XLSX import result: %+v", result)
	}
	var stored []entities.UsageEvent
	if err := db.Order("id").Find(&stored).Error; err != nil {
		t.Fatal(err)
	}
	wantByReq := map[string]time.Time{
		"serial-15-hour": wantOneAM,
		"serial-17-hour": wantOneAM,
		"serial-15-sec":  wantMorning,
		"serial-17-sec":  wantMorning,
	}
	for _, event := range stored {
		wantAt, ok := wantByReq[event.RequestID]
		if !ok || !event.Timestamp.Equal(wantAt) {
			t.Fatalf("event %q timestamp = %s, want %s", event.RequestID, event.Timestamp.Format(time.RFC3339Nano), wantAt.Format(time.RFC3339Nano))
		}
	}
	csvCross := fmt.Sprintf(usageImportCSVHeader+",request_id\n"+
		"%s,m1,10,2,serial-15-hour\n%s,m2,10,2,serial-17-hour\n%s,m3,10,2,serial-15-sec\n%s,m4,10,2,serial-17-sec\n",
		wantOneAM.Format(time.RFC3339Nano), wantOneAM.Format(time.RFC3339Nano),
		wantMorning.Format(time.RFC3339Nano), wantMorning.Format(time.RFC3339Nano))
	crossResult := importUsageEventFile(t, importer, usageImportFile(target, "cross.csv"), csvCross)
	if crossResult.ImportedCount != 0 || usageImportSkipCounts(crossResult)["duplicate"] != 4 {
		t.Fatalf("CSV cross-import did not dedupe XLSX rounded timestamps: %+v", crossResult)
	}

	// 热表中存在带亚秒时间戳的同 execution_id 事件时，导入截断或进位至整秒的记录仍应命中去重窗口。
	existing := []entities.UsageEvent{
		storedUsageEventFee(entities.UsageEvent{
			Timestamp: wantMorning.Add(789 * time.Millisecond), ExecutionID: new("exec-subsec-after"),
			RequestID: "existing-after", Model: "gpt-5", APIGroupKey: "unknown", InputTokens: 5, OutputTokens: 3, TotalTokens: 8,
		}, 0, false),
		storedUsageEventFee(entities.UsageEvent{
			Timestamp: wantMorning.Add(-250 * time.Millisecond), ExecutionID: new("exec-subsec-before"),
			RequestID: "existing-before", Model: "gpt-5", APIGroupKey: "unknown", InputTokens: 5, OutputTokens: 3, TotalTokens: 8,
		}, 0, false),
	}
	if _, _, err := repository.InsertUsageEvents(db, existing); err != nil {
		t.Fatal(err)
	}
	truncatedCSV := fmt.Sprintf(usageImportCSVHeader+",execution_id,request_id\n"+
		"%s,gpt-5,5,3,exec-subsec-after,import-truncated-1\n%s,gpt-5,5,3,exec-subsec-before,import-truncated-2\n",
		wantMorning.Format(time.RFC3339), wantMorning.Format(time.RFC3339))
	subsecResult := importUsageEventFile(t, importer, usageImportFile(target, "subsec.csv"), truncatedCSV)
	if subsecResult.ImportedCount != 0 || usageImportSkipCounts(subsecResult)["duplicate"] != 2 {
		t.Fatalf("sub-second execution_id dedupe missed hot candidates: %+v", subsecResult)
	}
}

func TestUsageEventImportXLSXSkipsRowsWithFormulaErrorsInImportedColumns(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		Now: func() time.Time { return time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC) }, PricingCatalog: emptyPricingCatalogForTest(),
	}))
	target := createUsageImportTarget(t, db, &entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "xlsx", Name: "XLSX"}, "sk-xlsx-target")
	// 导入列中的公式错误值按数据有误跳过，未使用列中的错误值不影响该行，后续正常行继续导入。
	xlsx := createUsageImportXLSX(t, map[string]string{"xl/worksheets/sheet1.xml": `<worksheet><sheetData>
  <row r="1"><c r="A1" t="str"><v>timestamp</v></c><c r="B1" t="str"><v>model</v></c><c r="C1" t="str"><v>input_tokens</v></c><c r="D1" t="str"><v>output_tokens</v></c><c r="E1" t="str"><v>request_id</v></c><c r="F1" t="str"><v>notes</v></c>
    <c r="G1" t="str"><v>cache_creation_tokens</v></c><c r="H1" t="str"><v>cache_creation_short_tokens</v></c><c r="I1" t="str"><v>cache_creation_long_tokens</v></c></row>
  <row r="2"><c r="A2" t="str"><v>2026-12-03T08:00:00Z</v></c><c r="B2" t="e"><f>VLOOKUP(X2,Y:Z,2,0)</f><v>#N/A</v></c><c r="C2"><v>1</v></c><c r="D2"><v>2</v></c><c r="E2" t="str"><v>formula-error</v></c></row>
  <row r="3"><c r="A3" t="str"><v>2026-12-03T08:00:01Z</v></c><c r="B3" t="str"><v>gpt-5</v></c><c r="C3"><v>1</v></c><c r="D3"><v>2</v></c><c r="E3" t="str"><v>unused-error</v></c><c r="F3" t="e"><v>#REF!</v></c>
    <c r="G3"><v>1</v></c><c r="H3"><v>0</v></c><c r="I3"><v>1</v></c></row>
  <row r="4"><c r="A4" t="str"><v>2026-12-03T08:00:02Z</v></c><c r="B4" t="str"><v>gpt-5</v></c><c r="C4"><v>1</v></c><c r="D4"><v>2</v></c><c r="G4"><v>1</v></c><c r="I4" t="e"><f>VLOOKUP(X4,Y:Z,2,0)</f><v>#N/A</v></c></row>
</sheetData></worksheet>`})
	result := importUsageEventFile(t, importer, usageImportFile(target, "errors.xlsx"), xlsx)
	if result.TotalRows != 3 || result.ImportedCount != 1 || result.SkippedCount != 2 ||
		!reflect.DeepEqual(result.SkippedRows, []service.UsageEventImportSkippedRow{{Row: 2, Reason: "invalid_field"}, {Row: 4, Reason: "invalid_field"}}) {
		t.Fatalf("unexpected formula error handling: %+v", result)
	}
	var events []entities.UsageEvent
	if err := db.Find(&events).Error; err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || events[0].RequestID != "unused-error" || events[0].Model != "gpt-5" {
		t.Fatalf("unexpected stored events: %+v", events)
	}
	if event := events[0]; event.CacheCreationTokens != 1 || !reflect.DeepEqual(event.CacheCreationShortTokens, new(int64(0))) || !reflect.DeepEqual(event.CacheCreationLongTokens, new(int64(1))) {
		t.Fatalf("XLSX lost the explicit zero or long-tier count: %+v", event)
	}
}

func TestUsageEventImportXLSXRejectsDamagedAndOversizedFiles(t *testing.T) {
	db := openUsageServiceTestDatabase(t)
	importer := service.NewUsageEventImportService(service.NewSyncServiceWithOptions(db, service.SyncServiceOptions{
		PricingCatalog: emptyPricingCatalogForTest(),
	}))
	target := createUsageImportTarget(t, db, &entities.UsageIdentity{AuthType: entities.UsageIdentityAuthTypeCredential, Identity: "xlsx", Name: "XLSX"}, "sk-xlsx-target")
	badXML := createUsageImportXLSX(t, map[string]string{"xl/worksheets/sheet1.xml": `<worksheet><sheetData>
  <row><c t="str"><v>timestamp</v></c><c t="str"><v>model</v></c><c t="str"><v>input_tokens</v></c><c t="str"><v>output_tokens</v></c></row>
  <row><c t="str"><v>2024-01-02T03:00:00Z</v></c><c t="str"><v>model</v></c><c><v>1</v></c><c><v>2</v></c></row>
  </sheetData></worksheet><other/>`})
	var oversized bytes.Buffer
	writer := zip.NewWriter(&oversized)
	chunk := bytes.Repeat([]byte{'x'}, 1<<20)
	for i, size := range []int{64, 65} {
		entry, err := writer.Create(fmt.Sprintf("extra-%d", i))
		if err != nil {
			t.Fatal(err)
		}
		for range size {
			if _, err := entry.Write(chunk); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, content string
		want          error
	}{
		{"zip", "not a zip", service.ErrUsageImportInvalidFile},
		{"late XML", badXML, service.ErrUsageImportInvalidFile},
		{"expansion", oversized.String(), service.ErrUsageImportFileTooLarge},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := importer.Import(t.Context(), func() (service.UsageEventImportFile, error) {
				file := usageImportFile(target, "bad.xlsx")
				file.Reader, file.Size = bytes.NewReader([]byte(tc.content)), int64(len(tc.content))
				return file, nil
			})
			if !errors.Is(err, tc.want) {
				t.Fatalf("got error %v, want %v", err, tc.want)
			}
			var count int64
			if err := db.Model(&entities.UsageEvent{}).Count(&count).Error; err != nil || count != 0 {
				t.Fatalf("invalid XLSX left %d records, err=%v", count, err)
			}
		})
	}
}
