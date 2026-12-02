import { HttpStatus, Logger } from '@nestjs/common';
import * as lark from '@larksuiteoapi/node-sdk';
import { Buffer } from 'node:buffer';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ResponseCode } from './constants/api_response_code';
import { BusinessException } from './interfaces/exception.interface';

export interface LarkCallContext {
  /** Use the actual SDK operation, e.g. minutes.v1.minuteTranscript.get. */
  operation: string;
  /** Original document/Wiki/Minutes URL, not a temporary download URL. */
  resourceUrl?: string;
  /** Necessary scopes for this operation, when already known. */
  requiredScopes?: readonly string[];
}

export interface LarkJsonResult {
  code?: number;
  msg?: string;
  request_id?: string;
  error?: { log_id?: string; permission_violations?: unknown };
}

export interface LarkFileResult {
  headers: unknown;
  writeFile(filePath: string): Promise<unknown>;
  getReadableStream(): Readable;
}

export type LarkFailureKind =
  | 'scope_missing'
  | 'resource_permission'
  | 'not_found'
  | 'deleted'
  | 'not_ready'
  | 'rate_limited'
  | 'configuration'
  | 'invalid_request'
  | 'upstream'
  | 'file_processing';

interface FailureDetails {
  provider: 'lark_openapi';
  operation: string;
  kind: LarkFailureKind;
  larkCode?: number;
  larkHttpStatus?: number;
  nativeMessage?: string;
  requestId?: string;
}

/** Preserves the template's error.code / error.message / error.details contract. */
export class LarkOpenApiException extends BusinessException {
  public readonly kind: LarkFailureKind;
  public readonly larkCode?: number;
  public readonly larkHttpStatus?: number;
  public readonly requestId?: string;

  constructor(
    code: ResponseCode,
    message: string,
    httpStatus: HttpStatus,
    details: FailureDetails,
  ) {
    super(code, message, httpStatus, JSON.stringify(details));
    this.name = 'LarkOpenApiException';
    this.kind = details.kind;
    this.larkCode = details.larkCode;
    this.larkHttpStatus = details.larkHttpStatus;
    this.requestId = details.requestId;
  }
}

let cachedClient:
  | {
      appId: string;
      appSecret: string;
      domain: lark.Domain | string;
      client: lark.Client;
    }
  | undefined;

const logger = new Logger('LarkOpenAPI');

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function configurationError(message: string): LarkOpenApiException {
  return new LarkOpenApiException(
    ResponseCode.SERVICE_UNAVAILABLE,
    message,
    HttpStatus.SERVICE_UNAVAILABLE,
    {
      provider: 'lark_openapi',
      operation: 'client.initialize',
      kind: 'configuration',
    },
  );
}

export function getLarkSdkDomain(): lark.Domain | string {
  const environment =
    process.env.FORCE_FRAMEWORK_ENVIRONMENT?.trim().toLowerCase();
  if (environment === 'boe') return 'https://open.feishu-boe.cn';
  if (environment === 'pre' || environment === 'online')
    return lark.Domain.Feishu;
  throw configurationError(
    '飞书集成部署环境尚未就绪，请应用开发者核对平台环境配置。',
  );
}

/** Call inside a business method. Importing this file never initializes credentials. */
export function getLarkClient(): lark.Client {
  const domain = getLarkSdkDomain();
  const appId = process.env.LARK_APP_ID;
  const appSecret = process.env.LARK_APP_SECRET;
  if (!appId || !appSecret) {
    throw configurationError(
      '飞书集成配置尚未就绪，请核对应用绑定与环境同步。',
    );
  }
  if (
    cachedClient?.appId === appId &&
    cachedClient.appSecret === appSecret &&
    cachedClient.domain === domain
  ) {
    return cachedClient.client;
  }
  // Use a private transport: token exchange and API calls share this timeout.
  const transport = lark.defaultHttpInstance.create({ timeout: 30_000 });
  const request: lark.HttpInstance['request'] = async (options) => {
    const response = await transport.request(options);
    return options.$return_headers
      ? { data: response.data, headers: response.headers }
      : response.data;
  };
  const httpInstance: lark.HttpInstance = {
    request,
    get: (url, options) => request({ ...options, url, method: 'GET' }),
    delete: (url, options) => request({ ...options, url, method: 'DELETE' }),
    head: (url, options) => request({ ...options, url, method: 'HEAD' }),
    options: (url, options) => request({ ...options, url, method: 'OPTIONS' }),
    post: (url, data, options) =>
      request({ ...options, url, data, method: 'POST' }),
    put: (url, data, options) =>
      request({ ...options, url, data, method: 'PUT' }),
    patch: (url, data, options) =>
      request({ ...options, url, data, method: 'PATCH' }),
  };
  const client = new lark.Client({
    appId,
    appSecret,
    appType: lark.AppType.SelfBuild,
    domain,
    httpInstance,
    // SDK error formatting can include request configuration. Emit safe diagnostics below.
    logger: { trace() {}, debug() {}, info() {}, warn() {}, error() {} },
  });
  cachedClient = { appId, appSecret, domain, client };
  return client;
}

function header(headers: unknown, key: string): string | undefined {
  const value = record(headers)?.[key];
  return typeof value === 'string' && value.length <= 200 ? value : undefined;
}

function nativeCode(body: unknown): number | undefined {
  const value = record(body)?.code;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^\d{1,10}$/.test(value))
    return Number(value);
  return undefined;
}

function nativeMessage(body: unknown): string | undefined {
  const value = record(body)?.msg;
  if (typeof value !== 'string' || value.length > 64 * 1024) return undefined;
  let text = value;
  const secret = process.env.LARK_APP_SECRET;
  if (secret) text = text.split(secret).join('[redacted]');
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+/gi, 'Bearer [redacted]')
    .replace(
      /\b(app_secret|access_token|tenant_access_token|user_access_token)\b(["']?\s*[:=]\s*["']?)[^"',\s}]+/gi,
      '$1$2[redacted]',
    )
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim();
  return text ? text.slice(0, 500) : undefined;
}

/** Emits one bounded completion record, without SDK objects or business content. */
function logCall(params: {
  context: LarkCallContext;
  startedAt: number;
  resultType: 'json' | 'file';
  phase: 'request' | 'consume';
  outcome: 'success' | 'failure';
  error?: unknown;
  cause?: unknown;
  requestId?: string;
}): void {
  const error = params.error;
  const failure = error instanceof LarkOpenApiException ? error : undefined;
  const transportCode = record(params.cause ?? error)?.code;
  const details = {
    provider: 'lark_openapi',
    operation: /^[a-zA-Z][a-zA-Z0-9_.]{0,159}$/.test(params.context.operation)
      ? params.context.operation
      : 'unknown',
    resultType: params.resultType,
    phase: params.phase,
    outcome: params.outcome,
    durationMs: Math.max(0, Date.now() - params.startedAt),
    kind: failure?.kind,
    larkCode:
      failure?.larkCode ??
      (params.outcome === 'success' && params.resultType === 'json'
        ? 0
        : undefined),
    larkHttpStatus: failure?.larkHttpStatus,
    requestId: failure?.requestId ?? params.requestId,
    transportCode:
      typeof transportCode === 'string' &&
      /^(ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNABORTED|ERR_CANCELED)$/.test(
        transportCode,
      )
        ? transportCode
        : undefined,
  };
  // Logging must not turn a completed call into a failure or replace its error.
  try {
    const message = JSON.stringify(details);
    if (params.outcome === 'success') logger.log(message);
    else logger.warn(message);
  } catch {
    // The caller's result remains authoritative when a log sink is unavailable.
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Limits apply only to error bodies; successful transcript streams are not truncated. */
async function errorBody(value: unknown): Promise<unknown> {
  const limit = 64 * 1024;
  if (typeof value === 'string') {
    return Buffer.byteLength(value) <= limit ? parseJson(value) : undefined;
  }
  if (Buffer.isBuffer(value)) {
    return value.length <= limit
      ? parseJson(value.toString('utf8'))
      : undefined;
  }
  if (!(value instanceof Readable)) return record(value);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let finished = false;
    const finish = (body: unknown, destroy = false): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      value.removeListener('data', onData);
      value.removeListener('end', onEnd);
      value.removeListener('error', onError);
      value.removeListener('close', onClose);
      if (destroy) value.destroy();
      resolve(body);
    };
    const onData = (chunk: unknown): void => {
      if (!Buffer.isBuffer(chunk) && typeof chunk !== 'string')
        return finish(undefined, true);
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > limit) return finish(undefined, true);
      chunks.push(buffer);
    };
    const onEnd = (): void =>
      finish(parseJson(Buffer.concat(chunks).toString('utf8')));
    const onError = (): void => finish(undefined, true);
    const onClose = (): void => finish(undefined);
    const timer = setTimeout(() => finish(undefined, true), 5000);
    value.on('data', onData);
    value.once('end', onEnd);
    value.once('error', onError);
    value.once('close', onClose);
  });
}

function resourceLink(context: LarkCallContext): string {
  if (!context.resourceUrl) return '';
  try {
    const url = new URL(context.resourceUrl);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return '';
    const href = url.href.replace(/[()<>]/g, (character: string) =>
      encodeURIComponent(character),
    );
    const label = context.operation.startsWith('minutes.')
      ? '打开妙记'
      : context.operation.startsWith('wiki.')
        ? '打开知识库节点'
        : '打开文档';
    return ` [${label}](${href})`;
  } catch {
    return '';
  }
}

function scopeLink(body: unknown, context: LarkCallContext): string {
  const violations = record(record(body)?.error)?.permission_violations;
  if (!Array.isArray(violations)) return '';
  const scopes = [
    ...new Set(
      violations.flatMap((item: unknown): string[] => {
        const violation = record(item);
        return violation?.type === 'action_scope_required' &&
          typeof violation.subject === 'string' &&
          /^[a-zA-Z0-9_:.-]+$/.test(violation.subject)
          ? [violation.subject]
          : [];
      }),
    ),
  ];
  if (!scopes.length) return '';
  const message = record(body)?.msg;
  const anyOf = typeof message === 'string' && /one of|任一/i.test(message);
  const known = context.requiredScopes?.filter((scope: string) =>
    scopes.includes(scope),
  );
  const preferred =
    context.operation === 'minutes.v1.minuteTranscript.get'
      ? 'minutes:minutes.transcript:export'
      : context.operation === 'minutes.v1.minute.get'
        ? 'minutes:minutes.basic:read'
        : context.operation.startsWith('docx.')
          ? 'docx:document:readonly'
          : context.operation === 'wiki.v2.space.getNode'
            ? 'wiki:wiki:readonly'
            : undefined;
  const selected = anyOf
    ? [
        (preferred && scopes.includes(preferred) ? preferred : undefined) ??
          known?.[0] ??
          scopes.find((scope: string) =>
            /:readonly$|\.basic:read$/.test(scope),
          ) ??
          scopes[0],
      ]
    : scopes;
  const appId = process.env.LARK_APP_ID;
  if (!appId || !/^cli_[a-zA-Z0-9]+$/.test(appId)) return '';
  const domain = getLarkSdkDomain();
  const base = typeof domain === 'string' ? domain : 'https://open.feishu.cn';
  return ` 请[申请飞书应用权限](${base}/app/${appId}/auth?q=${encodeURIComponent(selected.join(','))}&op_from=openapi)，权限审批及发布生效后重试。`;
}

function failure(
  context: LarkCallContext,
  body?: unknown,
  httpStatus?: number,
  headers?: unknown,
  kindOverride?: LarkFailureKind,
): LarkOpenApiException {
  const code = nativeCode(body);
  const originalMessage = nativeMessage(body);
  const error = record(record(body)?.error);
  const id =
    record(body)?.request_id ?? error?.log_id ?? header(headers, 'x-tt-logid');
  const requestId = typeof id === 'string' && id.length <= 200 ? id : undefined;
  let kind: LarkFailureKind = kindOverride ?? 'upstream';
  let responseCode = ResponseCode.BAD_GATEWAY;
  let status = HttpStatus.BAD_GATEWAY;
  let message = '飞书调用失败，请应用开发者根据诊断信息排查。';
  if (kindOverride === 'file_processing') {
    responseCode = ResponseCode.INTERNAL_ERROR;
    status = HttpStatus.INTERNAL_SERVER_ERROR;
    message = '飞书文件读取或保存失败，请应用开发者排查文件处理过程。';
  } else if (code === 99991672) {
    kind = 'scope_missing';
    responseCode = ResponseCode.FORBIDDEN;
    status = HttpStatus.FORBIDDEN;
    message =
      '当前绑定飞书应用缺少本次调用所需的 API 权限。请该应用管理员处理权限配置。' +
      scopeLink(body, context);
  } else if (code === 1770032 || code === 131006 || code === 2091005) {
    kind = 'resource_permission';
    responseCode = ResponseCode.FORBIDDEN;
    status = HttpStatus.FORBIDDEN;
    if (code === 1770032) {
      message =
        '当前绑定飞书应用没有这份文档的阅读权限。请文档拥有者或管理者通过右上角“…”→“…更多”→“添加文档应用”为该应用授权。';
    } else if (code === 131006) {
      message =
        '当前绑定飞书应用没有该知识库节点或空间的访问权限。请知识库管理员或节点管理者为该应用授权所需节点范围。';
    } else if (context.operation === 'minutes.v1.minuteTranscript.get') {
      message =
        '当前绑定飞书应用无法导出这篇妙记的文字记录。请妙记拥有者或管理者确认资源访问范围与导出权限。';
    } else if (context.operation === 'minutes.v1.minute.get') {
      message =
        '当前绑定飞书应用无法读取这篇妙记的基本信息。请妙记拥有者或管理者确认资源阅读权限。';
    } else {
      message =
        '当前绑定飞书应用无权执行本次妙记操作。请妙记拥有者或管理者确认资源与操作权限。';
    }
    message += resourceLink(context);
  } else if ([1770002, 131005, 2091002].includes(code ?? -1)) {
    kind = 'not_found';
    responseCode = ResponseCode.NOT_FOUND;
    status = HttpStatus.NOT_FOUND;
    message =
      '无法找到指定飞书资源，请检查原始链接、资源标识及实际访问范围。' +
      resourceLink(context);
  } else if (code === 1770003 || code === 2091004) {
    kind = 'deleted';
    responseCode = ResponseCode.NOT_FOUND;
    status = HttpStatus.NOT_FOUND;
    message = '指定飞书资源已被删除，请确认原始资源。' + resourceLink(context);
  } else if (code === 2091003) {
    kind = 'not_ready';
    responseCode = ResponseCode.CONFLICT;
    status = HttpStatus.CONFLICT;
    message =
      '妙记文字记录尚未就绪，请等待转写完成后重试。' + resourceLink(context);
  } else if (code === 99991400 || httpStatus === 429) {
    kind = 'rate_limited';
    responseCode = ResponseCode.TOO_MANY_REQUESTS;
    status = HttpStatus.TOO_MANY_REQUESTS;
    message = '飞书请求达到频率限制，请稍后重试。';
  } else if (code === 10014 || code === 99991671) {
    kind = 'configuration';
    responseCode = ResponseCode.SERVICE_UNAVAILABLE;
    status = HttpStatus.SERVICE_UNAVAILABLE;
    message = '飞书调用身份配置未生效，请应用开发者核对绑定与平台环境。';
  } else if (code === 2091001) {
    kind = 'invalid_request';
    responseCode = ResponseCode.BAD_REQUEST;
    status = HttpStatus.BAD_REQUEST;
    message = '飞书请求参数有误，请应用开发者核对资源标识与本次操作的参数。';
  } else if (httpStatus === 400) {
    responseCode = ResponseCode.BAD_REQUEST;
    status = HttpStatus.BAD_REQUEST;
    message = '飞书拒绝本次请求，请根据返回原因处理。';
  }
  if (originalMessage) {
    const plainMessage = originalMessage.replace(/[\\`*_\[\]()<>]/g, '\\$&');
    message += ` 飞书返回：${plainMessage}`;
  }
  const details: FailureDetails = {
    provider: 'lark_openapi',
    operation: context.operation,
    kind,
    larkCode: code,
    larkHttpStatus: httpStatus,
    nativeMessage: originalMessage,
    requestId,
  };
  // Never serialize the original SDK error, credentials, request config or transcript.
  return new LarkOpenApiException(responseCode, message, status, details);
}

async function requestFailure(
  error: unknown,
  context: LarkCallContext,
): Promise<LarkOpenApiException> {
  const response = record(record(error)?.response);
  const body = await errorBody(response?.data ?? error);
  const status =
    typeof response?.status === 'number' ? response.status : undefined;
  return failure(context, body, status, response?.headers);
}

/** Checks the JSON business code as well as rejected HTTP requests; never retries writes. */
export async function callLarkJson<T extends LarkJsonResult>(
  context: LarkCallContext,
  request: (client: lark.Client) => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await request(getLarkClient());
    if (result?.code !== 0) throw failure(context, result);
    const requestId =
      header(result, 'request_id') ?? header(result.error, 'log_id');
    logCall({
      context,
      startedAt,
      resultType: 'json',
      phase: 'request',
      outcome: 'success',
      requestId,
    });
    return result;
  } catch (error: unknown) {
    const normalized =
      error instanceof BusinessException
        ? error
        : await requestFailure(error, context);
    logCall({
      context,
      startedAt,
      resultType: 'json',
      phase: 'request',
      outcome: 'failure',
      error: normalized,
      cause: error,
    });
    throw normalized;
  }
}

/** Consume the successful download once; local consumption errors are not resource permissions. */
export async function callLarkFile<T>(
  context: LarkCallContext,
  request: (client: lark.Client) => Promise<LarkFileResult>,
  consume: (file: LarkFileResult) => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  let phase: 'request' | 'consume' = 'request';
  let file: LarkFileResult;
  try {
    file = await request(getLarkClient());
    if (
      typeof file?.getReadableStream !== 'function' ||
      typeof file.writeFile !== 'function'
    ) {
      throw failure(context, file);
    }
    if (header(file.headers, 'content-type')?.includes('application/json')) {
      throw failure(
        context,
        await errorBody(file.getReadableStream()),
        200,
        file.headers,
      );
    }
    phase = 'consume';
    // Application validation/database errors retain their contract in this phase.
    const result = await consume({
      headers: file.headers,
      getReadableStream: () => file.getReadableStream(),
      // Only this file I/O boundary converts source-stream and destination-file failures.
      writeFile: async (filePath: string) => {
        try {
          await pipeline(file.getReadableStream(), createWriteStream(filePath));
          return filePath;
        } catch (error: unknown) {
          if (error instanceof BusinessException) throw error;
          throw failure(
            context,
            undefined,
            undefined,
            file.headers,
            'file_processing',
          );
        }
      },
    });
    logCall({
      context,
      startedAt,
      resultType: 'file',
      phase,
      outcome: 'success',
      requestId: header(file.headers, 'x-tt-logid'),
    });
    return result;
  } catch (error: unknown) {
    const normalized =
      phase === 'request' && !(error instanceof BusinessException)
        ? await requestFailure(error, context)
        : error;
    logCall({
      context,
      startedAt,
      resultType: 'file',
      phase,
      outcome: 'failure',
      error: normalized,
      cause: error,
    });
    throw normalized;
  }
}
