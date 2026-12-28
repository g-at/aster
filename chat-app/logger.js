// Aster's log. Records go through the OpenTelemetry logs API so they reach
// Superlog with their trace ID, and errors keep their stack trace.

const { logs, SeverityNumber } = require('@opentelemetry/api');
const { version } = require('./package.json');

const otelLogger = logs.getLogger('aster', version);

function info(message, attributes = {}) {
  otelLogger.emit({
    severityNumber: SeverityNumber.INFO,
    severityText: 'INFO',
    body: message,
    attributes,
  });
}

function error(message, err, attributes = {}) {
  otelLogger.emit({
    severityNumber: SeverityNumber.ERROR,
    severityText: 'ERROR',
    body: message,
    exception: err,
    attributes,
  });
}

module.exports = { info, error };
