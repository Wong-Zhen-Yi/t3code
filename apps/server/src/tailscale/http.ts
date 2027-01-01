import { AuthAccessReadScope, AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpForbiddenError } from "@t3tools/contracts/environmentConnectHttp";
import {
  EnvironmentHttpApi,
  EnvironmentTailscaleApprovalPendingError,
} from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { checkRequestDpopProof } from "../auth/dpop.ts";
import {
  annotateEnvironmentRequest,
  appendSessionCookie,
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { deriveAuthClientMetadata } from "../auth/utils.ts";
import * as TailscaleAccessService from "./TailscaleAccessService.ts";

const CREDENTIAL_RESPONSE_HEADERS = {
  "cache-control": "no-store",
  pragma: "no-cache",
} as const;

const appendCredentialResponseHeaders = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(HttpServerResponse.setHeaders(response, CREDENTIAL_RESPONSE_HEADERS)),
);

const currentTraceId = Effect.currentParentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.orElseSucceed(() => "unavailable"),
);

function handlePeerErrors<A>(
  operation: Effect.Effect<A, TailscaleAccessService.TailscalePeerAuthError>,
) {
  return operation.pipe(
    Effect.catchTags({
      TailscaleAccessDisabledError: (error) =>
        Effect.fail(new EnvironmentHttpForbiddenError({ message: error.message })),
      TailscaleDeviceApprovalPendingError: (error) =>
        currentTraceId.pipe(
          Effect.flatMap((traceId) =>
            Effect.fail(
              new EnvironmentTailscaleApprovalPendingError({
                code: "tailscale_approval_pending",
                nodeId: error.nodeId,
                deviceName: error.deviceName,
                traceId,
              }),
            ),
          ),
        ),
      TailscalePeerRejectedError: () => failEnvironmentAuthInvalid("invalid_credential"),
      TailscaleTrustStoreError: (error) => failEnvironmentInternal("internal_error", error),
      ServerSettingsError: (error) => failEnvironmentInternal("internal_error", error),
    }),
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
        EnvironmentAuth.serverAuthCredentialFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("access_token_issuance_failed", error),
    ),
  );
}

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "tailscale",
  Effect.fnUntraced(function* (handlers) {
    const tailscaleAccess = yield* TailscaleAccessService.TailscaleAccessService;
    const sessions = yield* SessionStore.SessionStore;

    return handlers
      .handle(
        "auth",
        Effect.fn("environment.tailscale.auth")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          const request = yield* HttpServerRequest.HttpServerRequest;
          const proof =
            args.headers.dpop !== undefined
              ? yield* checkRequestDpopProof({ request }).pipe(
                  Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
                    failEnvironmentAuthInvalid(
                      "invalid_credential",
                      EnvironmentAuth.serverAuthDpopFailureReason(error),
                    ),
                  ),
                  Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
                    failEnvironmentInternal("access_token_issuance_failed", error),
                  ),
                )
              : undefined;

          yield* appendCredentialResponseHeaders;
          return yield* tailscaleAccess
            .authenticatePeerRequest({
              request,
              clientMetadata: deriveAuthClientMetadata({
                request,
                presented: {
                  ...(args.payload.client_label ? { label: args.payload.client_label } : {}),
                  ...(args.payload.client_device_type
                    ? { deviceType: args.payload.client_device_type }
                    : {}),
                  ...(args.payload.client_os ? { os: args.payload.client_os } : {}),
                },
              }),
              ...(proof ? { proof } : {}),
            })
            .pipe(handlePeerErrors);
        }),
      )
      .handle(
        "browserSession",
        Effect.fn("environment.tailscale.browserSession")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          const request = yield* HttpServerRequest.HttpServerRequest;
          yield* appendCredentialResponseHeaders;
          const result = yield* tailscaleAccess
            .authenticateBrowserRequest({
              request,
              clientMetadata: deriveAuthClientMetadata({ request }),
            })
            .pipe(handlePeerErrors);
          yield* appendSessionCookie(
            request,
            sessions.cookieName,
            result.sessionToken,
            result.response.expiresAt,
          );
          return result.response;
        }),
      )
      .handle(
        "status",
        Effect.fn("environment.tailscale.status")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthAccessReadScope);
          return yield* tailscaleAccess.getStatus.pipe(
            Effect.catchTags({
              TailscaleTrustStoreError: (error) => failEnvironmentInternal("internal_error", error),
            }),
          );
        }),
      )
      .handle(
        "control",
        Effect.fn("environment.tailscale.control")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          return yield* tailscaleAccess.runControl(args.payload);
        }),
      )
      .handle(
        "discover",
        Effect.fn("environment.tailscale.discover")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthAccessReadScope);
          return yield* tailscaleAccess.discoverEnvironments;
        }),
      )
      .handle(
        "approveDevice",
        Effect.fn("environment.tailscale.approveDevice")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          return yield* tailscaleAccess.approveDevice(args.payload.device).pipe(
            Effect.catchTags({
              TailscaleTrustStoreError: (error) => failEnvironmentInternal("internal_error", error),
            }),
          );
        }),
      )
      .handle(
        "revokeDevice",
        Effect.fn("environment.tailscale.revokeDevice")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          return yield* tailscaleAccess.revokeDevice(args.payload.device).pipe(
            Effect.catchTags({
              TailscaleTrustStoreError: (error) => failEnvironmentInternal("internal_error", error),
            }),
            Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
              failEnvironmentInternal("client_session_revoke_failed", error),
            ),
          );
        }),
      )
      .handle(
        "dismissDevice",
        Effect.fn("environment.tailscale.dismissDevice")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          return yield* tailscaleAccess.dismissPendingDevice(args.payload.device).pipe(
            Effect.catchTags({
              TailscaleTrustStoreError: (error) => failEnvironmentInternal("internal_error", error),
            }),
          );
        }),
      );
  }),
);
