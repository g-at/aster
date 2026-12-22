// OpenTelemetry setup for Aster, loaded before the app with
// `node --require ./instrumentation.js server.js` so the automatic
// instrumentation covers express, http and node itself.
//
// Telemetry goes to Superlog over OTLP/HTTP. The exporters read
// OTEL_EXPORTER_OTLP_* themselves; a Superlog ingest key in
// SUPERLOG_INGEST_KEY fills them in when they are not set. With no
// configuration at all, telemetry stays off and the app runs as before.

const path = require('node:path');
const fs = require('node:fs');

const { version } = require('./package.json');

const SUPERLOG_ENDPOINT = 'https://superlog.sh/api/ingest';

// The SDK reads its variables when it starts, so the env file has to load first.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

function superlogConfigured() {
  const key = process.env.SUPERLOG_INGEST_KEY || '';
  if (!process.env.OTEL_EXPORTER_OTLP_HEADERS && key.startsWith('sl_ingest_')) {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT =
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT || SUPERLOG_ENDPOINT;
    process.env.OTEL_EXPORTER_OTLP_HEADERS = `x-api-key=${key}`;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = process.env.OTEL_EXPORTER_OTLP_PROTOCOL || 'http/protobuf';
  }
  return Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT && process.env.OTEL_EXPORTER_OTLP_HEADERS);
}

if (superlogConfigured()) {
  const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
  const { OTLPLogExporter } = require('@opentelemetry/exporter-logs-otlp-proto');
  const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-proto');
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto');
  const { resourceFromAttributes } = require('@opentelemetry/resources');
  const { BatchLogRecordProcessor } = require('@opentelemetry/sdk-logs');
  const { PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics');
  const { NodeSDK } = require('@opentelemetry/sdk-node');

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      'service.name': 'aster',
      'service.version': process.env.GIT_COMMIT_SHA || version,
      'deployment.environment.name': process.env.NODE_ENV || 'development',
    }),
    traceExporter: new OTLPTraceExporter(),
    metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() })],
    logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
    instrumentations: [
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-fs': { enabled: false },
      }),
    ],
  });

  sdk.start();

  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => void sdk.shutdown().finally(() => process.exit(0)));
  }
}
