/**
 * Transport & Logistics Management System (TMS)
 * Phase 17 — Excel & Report Exports Module
 */

var ExportModule = (function () {

  /**
   * Fetches the entire master Google Spreadsheet as .xlsx base64 string
   */
  function exportMasterXlsx() {
    var spreadsheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    if (!spreadsheetId) {
      throw new Error('SPREADSHEET_ID script property is not configured.');
    }

    if (typeof TrashbinModule !== 'undefined' && TrashbinModule.placeTestingSheetsAtLast) {
      TrashbinModule.placeTestingSheetsAtLast();
    }

    SpreadsheetApp.flush();

    var filename = 'TMS_Master_Database_' + new Date().toISOString().substring(0, 10) + '.xlsx';
    var exportUrl = 'https://docs.google.com/spreadsheets/d/' + spreadsheetId + '/export?format=xlsx';

    try {
      var options = {
        headers: {
          Authorization: 'Bearer ' + ScriptApp.getOAuthToken()
        },
        muteHttpExceptions: true
      };

      var response = UrlFetchApp.fetch(exportUrl, options);
      if (response.getResponseCode() === 200) {
        var bytes = response.getBlob().getBytes();
        var base64Data = Utilities.base64Encode(bytes);

        AuditModule.writeAuditLog('export', spreadsheetId, 'EXPORT_MASTER_XLSX', '', 'Exported .xlsx snapshot');

        return {
          filename: filename,
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          base64Data: base64Data,
          downloadUrl: exportUrl
        };
      }
    } catch (err) {
      Logger.log('ExportModule.exportMasterXlsx fetch fallback: ' + err.message);
    }

    AuditModule.writeAuditLog('export', spreadsheetId, 'EXPORT_MASTER_XLSX', '', 'Exported via direct download URL');

    return {
      filename: filename,
      downloadUrl: exportUrl,
      spreadsheetId: spreadsheetId
    };
  }

  /**
   * Neutralizes spreadsheet formula injection (CSV/Excel/Sheets) while preserving
   * legitimate finite numbers (including negative decimals like -1250.50) and quoting
   * all cells per RFC 4180.
   */
  function sanitizeCsvCell(value) {
    if (value === null || value === undefined || value === '') {
      return '""';
    }
    if (typeof value === 'number') {
      return isFinite(value) ? '"' + String(value) + '"' : '""';
    }
    var s = String(value);
    var isPlainNumeric = /^\s*-?\d+(?:\.\d+)?\s*$/.test(s);
    if (!isPlainNumeric) {
      var trimmedLead = s.replace(/^[ \t\r\n]+/, '');
      var firstRaw = s.charAt(0);
      var firstTrim = trimmedLead.charAt(0);
      if (
        firstRaw === '=' || firstRaw === '+' || firstRaw === '-' || firstRaw === '@' || firstRaw === '\t' || firstRaw === '\r' ||
        firstTrim === '=' || firstTrim === '+' || firstTrim === '-' || firstTrim === '@'
      ) {
        s = "'" + s;
      }
    }
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function serializeCsvRow(values) {
    return values.map(sanitizeCsvCell).join(',') + '\n';
  }

  /**
   * Generates CSV report data string for any entity or report
   */
  function exportReportCsv(params) {
    params = params || {};
    var reportType = params.report || 'enquiries';
    var csvContent = '';
    var filename = 'TMS_Report_' + String(reportType).replace(/[^a-zA-Z0-9_-]/g, '_') + '_' + new Date().toISOString().substring(0, 10) + '.csv';

    if (reportType === 'enquiries') {
      var enquiries = SheetRepoModule.getAllRows('enquiries').filter(function (e) { return !e.deletedAt; });
      var headers = ['Enquiry ID', 'Transaction No', 'Creation Date', 'Company ID', 'Client ID', 'Type', 'Vehicle No', 'Container No', 'Driver Phone', 'Stage', 'Freight Amount', 'Halting Amount'];
      csvContent = serializeCsvRow(headers);
      enquiries.forEach(function (e) {
        var row = [
          e.id || '',
          e.transactionNo || '',
          e.createdAt || '',
          e.companyId || '',
          e.clientId || '',
          e.loadingType || '',
          e.vehicleNo || '',
          e.containerNo || '',
          e.driverPhone || '',
          e.stage || '',
          e.freightAmount !== undefined && e.freightAmount !== null && e.freightAmount !== '' ? e.freightAmount : 0,
          e.haltingAmount !== undefined && e.haltingAmount !== null && e.haltingAmount !== '' ? e.haltingAmount : 0
        ];
        csvContent += serializeCsvRow(row);
      });
    } else if (reportType === 'bills') {
      var bills = SheetRepoModule.getAllRows('bills').filter(function (b) { return !b.deletedAt; });
      var bHeaders = ['Bill ID', 'Bill Number', 'Sequence', 'Financial Year', 'Status', 'Billing Date', 'Company ID', 'Client ID', 'Total Amount', 'Processed At'];
      csvContent = serializeCsvRow(bHeaders);
      bills.forEach(function (b) {
        var bRow = [
          b.id || '',
          b.billNumber || '',
          b.billSeq || 0,
          b.financialYear || '',
          b.status || '',
          b.billingDate || '',
          b.companyId || '',
          b.clientId || '',
          b.totalAmount !== undefined && b.totalAmount !== null && b.totalAmount !== '' ? b.totalAmount : 0,
          b.processedAt || ''
        ];
        csvContent += serializeCsvRow(bRow);
      });
    } else {
      csvContent = serializeCsvRow(['Report Type', 'Exported Timestamp']) + serializeCsvRow([reportType, new Date().toISOString()]);
    }

    AuditModule.writeAuditLog('export', reportType, 'EXPORT_REPORT_CSV', '', filename);

    return {
      filename: filename,
      contentType: 'text/csv',
      csvData: csvContent
    };
  }

  return {
    exportMasterXlsx: exportMasterXlsx,
    exportReportCsv: exportReportCsv,
    sanitizeCsvCell: sanitizeCsvCell
  };
})();

if (typeof module !== 'undefined') {
  module.exports = ExportModule;
}
