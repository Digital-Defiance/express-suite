# Implementation Plan: TOTP Two-Factor Authentication

## Overview

This plan implements optional, per-account TOTP 2FA across four packages: `suite-core-lib` (interface extension), `node-express-suite` (TotpService, middleware, response types), `node-express-suite-mongo` (schema, JwtService, UserService, UserController endpoints), and `express-suite-react-components` (UI components, AuthService methods). Each task builds incrementally, starting with shared interfaces and core services, then wiring backend endpoints, and finally integrating the frontend.

## Tasks

- [x] 1. Extend shared interfaces and types
  - [x] 1.1 Add TOTP fields to `IUserBase` in `suite-core-lib`
    - Add optional `totpEnabled?: boolean`, `totpSecret?: string`, and `totpPendingSecret?: string` fields to `IUserBase` in `packages/digitaldefiance-suite-core-lib/src/interfaces/bases/user.ts`
    - All three fields must be optional (`?`) to maintain backward compatibility
    - _Requirements: 1.7, 14.6_

  - [x] 1.2 Extend API response types in `node-express-suite`
    - Update `IApiLoginResponse` in `src/interfaces/api-responses/login-response.ts` to make `user`, `token`, and `serverPublicKey` optional and add optional `pendingTotpToken?: string`
    - Update `IApiUserSettingsResponse` in `src/interfaces/api-responses/user-settings-response.ts` to add `totpEnabled: boolean` to the `settings` object
    - Create new `IApiTotpSetupResponse` interface extending `IApiMessageResponse` with `provisioningUri: string` and `secret: string`
    - Export the new interface from `src/interfaces/api-responses/index.ts`
    - _Requirements: 6.6, 10.8, 3.4_

  - [x] 1.3 Add `TOTP` key to `ServiceKeys` in `node-express-suite`
    - Add `TOTP: 'totp'` to `ServiceKeys` in `src/container/service-definitions.ts`
    - Add corresponding entry in `ServiceMap` typed as `unknown` (concrete type in downstream package)
    - _Requirements: 2.5_

- [x] 2. Implement TotpService in `node-express-suite`
  - [x] 2.1 Create `TotpService` class
    - Create `packages/digitaldefiance-node-express-suite/src/services/totp.ts`
    - Implement `generateSecret()` using `otplib` `authenticator.generateSecret()` ensuring ≥160 bits (20 bytes) of entropy
    - Implement `generateProvisioningUri(secret, accountLabel, issuer)` using `authenticator.keyuri()` returning an `otpauth://totp/` URI
    - Implement `verifyCode(secret, code)` using `authenticator.check()` with `window: 1` for ±1 step clock skew tolerance; return boolean, never throw for invalid codes
    - Export from `src/services/index.ts`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_

  - [x] 2.2 Write property test: TOTP Secret Minimum Entropy
    - **Property 1: TOTP Secret Minimum Entropy**
    - Create `packages/digitaldefiance-node-express-suite/src/services/__tests__/totp.property.spec.ts`
    - For any generated TOTP secret, decoding from base32 must yield ≥20 bytes
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 2.1**

  - [x] 2.3 Write property test: Provisioning URI Validity
    - **Property 2: Provisioning URI Validity**
    - For any valid base32 secret, non-empty account label, and non-empty issuer, the URI must start with `otpauth://totp/`, contain the issuer, and contain the account label
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 2.2**

  - [x] 2.4 Write property test: TOTP Code Round-Trip
    - **Property 3: TOTP Code Round-Trip**
    - For any valid TOTP secret, generating a code and verifying it against the same secret must return `true`
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 2.3, 2.6**

  - [x] 2.5 Write property test: TOTP Verification Never Throws
    - **Property 4: TOTP Verification Never Throws**
    - For any valid TOTP secret and any 6-digit string, `verifyCode` must return a boolean and never throw
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 2.4, 2.7**

  - [x] 2.6 Write unit tests for TotpService
    - Create `packages/digitaldefiance-node-express-suite/src/services/__tests__/totp.spec.ts`
    - Test secret generation length, provisioning URI format with specific inputs, verification with known valid/invalid codes, clock skew tolerance
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

- [x] 3. Update auth middleware for pending TOTP tokens
  - [x] 3.1 Modify `authenticateToken` middleware in `node-express-suite`
    - In `src/middlewares/authenticate-token.ts`, after successful JWT signature verification, inspect decoded payload for `pendingTotp: true`
    - When `pendingTotp` is `true` and request path is `POST /user/totp/verify`, allow the request through (attach `userId` to `req.user` with minimal claims)
    - When `pendingTotp` is `true` for any other endpoint, return HTTP 401 with message "TOTP verification required"
    - Full JWT requests continue to work exactly as before
    - _Requirements: 6.8, 12.1, 12.3, 14.1_

  - [x] 3.2 Write property test: Pending Token Rejected on Protected Endpoints
    - **Property 9: Pending Token Rejected on Protected Endpoints**
    - For any protected endpoint other than `POST /user/totp/verify`, a request with a valid pending TOTP token must be rejected with HTTP 401
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 6.8, 12.1**

  - [x] 3.3 Write unit tests for auth middleware TOTP handling
    - Create `packages/digitaldefiance-node-express-suite/src/__tests__/totp-middleware.spec.ts`
    - Test: pending token rejected on protected endpoints, pending token allowed on `/user/totp/verify`, full JWT still works normally, expired pending token returns 401
    - _Requirements: 6.8, 12.1, 12.2_

- [x] 4. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Extend MongoDB schema and JwtService
  - [x] 5.1 Add TOTP fields to `createUserSchema` in `node-express-suite-mongo`
    - In `src/schemas/user.ts`, add `totpEnabled` (Boolean, default `false`, required `true`), `totpSecret` (String, required `false`), and `totpPendingSecret` (String, required `false`) to the schema definition
    - Add a Mongoose schema-level validator: when `totpEnabled` is `true`, `totpSecret` must be present and non-empty
    - Ensure backward compatibility: callers not passing TOTP options get `totpEnabled` defaulting to `false`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 14.2_

  - [x] 5.2 Add `signPendingTotpToken` to `JwtService` in `node-express-suite-mongo`
    - In `src/services/jwt.ts`, add a `signPendingTotpToken(userId: string, jwtSecret: string): string` method
    - Token payload: `{ userId, pendingTotp: true }`, signed with same algorithm as full tokens, expiry 600 seconds (10 minutes)
    - No roles or privilege claims in the pending token
    - _Requirements: 6.2, 12.2, 12.4, 12.5_

  - [x] 5.3 Write property test: Pending Token Structure
    - **Property 8: Pending Token Structure**
    - For any generated pending TOTP token, decoding must reveal: `userId` string, `pendingTotp === true`, expiry ≤ 600 seconds, no `roles` or privilege claims
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 6.2, 12.2, 12.5**

  - [x] 5.4 Write unit tests for schema and JwtService TOTP extensions
    - Test: `totpEnabled=true` without `totpSecret` fails validation, default values are correct, backward compatibility with no TOTP fields, pending token contains correct claims and expiry
    - _Requirements: 1.4, 1.5, 1.6, 6.2, 12.2, 14.2_

- [x] 6. Modify UserService login flow for TOTP
  - [x] 6.1 Intercept login responses in `UserController.tokenVerifiedResponse` and login endpoints
    - In `src/controllers/user.ts`, modify the `directLoginChallenge`, `emailLoginChallenge`, `useBackupCodeLogin`, and any password-based login endpoints
    - After successful primary credential verification, check `userDoc.totpEnabled`
    - If `true`: call `jwtService.signPendingTotpToken(userId, jwtSecret)` and return `{ pendingTotpToken, message: "TOTP verification required" }` instead of the full JWT response
    - If `false`: proceed with existing flow unchanged, no `pendingTotpToken` in response
    - _Requirements: 6.1, 6.7, 14.1_

  - [x] 6.2 Write property test: TOTP-Enabled Login Yields Pending Token
    - **Property 6: TOTP-Enabled Login Yields Pending Token**
    - For any user with `totpEnabled = true`, after successful primary credential verification, the response must contain `pendingTotpToken` and must NOT contain a full JWT `token` or `user`
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 6.1**

  - [x] 6.3 Write property test: Non-TOTP Login Unchanged
    - **Property 7: Non-TOTP Login Unchanged**
    - For any user with `totpEnabled = false`, after successful primary credential verification, the response must contain `token` and `user` and must NOT contain `pendingTotpToken`
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 6.7, 14.1**

- [x] 7. Implement TOTP controller endpoints in `node-express-suite-mongo`
  - [x] 7.1 Implement `POST /user/totp/setup` endpoint
    - Add route to `UserController` requiring full JWT auth
    - If `totpEnabled` is already `true`, return HTTP 409
    - Generate new TOTP secret via `TotpService.generateSecret()`
    - Encrypt secret with user's ECIES public key via `member.encryptData()`
    - Store encrypted secret as `totpPendingSecret` on user document (overwrite any existing)
    - Return `{ provisioningUri, secret, message }` with raw base32 secret (returned only once)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 13.1, 13.4_

  - [x] 7.2 Implement `POST /user/totp/confirm` endpoint
    - Add route to `UserController` requiring full JWT auth
    - Validate `code` field is exactly 6 digits (`/^\d{6}$/`)
    - If `totpPendingSecret` is absent, return HTTP 400
    - Decrypt `totpPendingSecret` via `member.decryptData()`
    - Verify code via `TotpService.verifyCode()`
    - If valid: move encrypted `totpPendingSecret` → `totpSecret`, set `totpEnabled = true`, clear `totpPendingSecret`, return HTTP 200
    - If invalid: return HTTP 400, no state change
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 13.2_

  - [x] 7.3 Implement `POST /user/totp/disable` endpoint
    - Add route to `UserController` requiring full JWT auth
    - Validate `code` field is exactly 6 digits
    - If `totpEnabled` is `false`, return HTTP 409
    - Decrypt `totpSecret` via `member.decryptData()`
    - Verify code via `TotpService.verifyCode()`
    - If valid: set `totpEnabled = false`, clear `totpSecret` and `totpPendingSecret`, return HTTP 200
    - If invalid: return HTTP 400, no state change
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 13.2_

  - [x] 7.4 Implement `POST /user/totp/verify` endpoint
    - Add route to `UserController` accepting pending TOTP token (validated by middleware special-case)
    - Validate `code` field is exactly 6 digits
    - Load user by `userId` from the pending token
    - Decrypt `totpSecret` via `member.decryptData()`
    - Verify code via `TotpService.verifyCode()`
    - If valid: issue full JWT via `JwtService.signToken()`, return HTTP 200 with `{ token, user, serverPublicKey, message }`
    - If invalid: return HTTP 400
    - Expired/invalid pending token: return HTTP 401 (handled by middleware)
    - _Requirements: 6.3, 6.4, 6.5, 12.3, 12.4, 13.2_

  - [x] 7.5 Implement `POST /user/totp/reset` endpoint
    - Add route to `UserController` requiring full JWT auth
    - Validate `code` field is exactly 6 digits (`/^\d{6}$/`)
    - If `totpEnabled` is `false`, return HTTP 409 (user should use setup instead)
    - Decrypt `totpSecret` via `member.decryptData()` and verify code via `TotpService.verifyCode()`
    - If invalid: return HTTP 400, no state change
    - If valid: generate new TOTP secret via `TotpService.generateSecret()`, encrypt with user's ECIES public key, store as `totpPendingSecret` (existing `totpSecret` and `totpEnabled` remain unchanged)
    - Return `{ provisioningUri, secret, message }` with raw base32 secret (returned only once)
    - User must call `POST /user/totp/confirm` to activate the new secret
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 13.1, 13.4_

  - [x] 7.6 Update `getSettings` to include `totpEnabled`
    - In `UserController.getSettings`, add `totpEnabled: userDoc?.totpEnabled || false` to the settings response object
    - _Requirements: 10.8_

  - [x] 7.7 Write property test: Code Format Validation
    - **Property 5: Code Format Validation**
    - For any string that does not match `/^\d{6}$/`, the TOTP endpoints (confirm, disable, verify, reset) must reject with a validation error
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 4.6**

  - [x] 7.8 Write property test: ECIES Encryption Round-Trip for TOTP Secret
    - **Property 10: ECIES Encryption Round-Trip for TOTP Secret**
    - For any generated TOTP secret, encrypting with a user's ECIES public key and decrypting must yield the original base32 string
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 13.1**

  - [x] 7.9 Write unit tests for TOTP controller endpoints
    - Create `packages/digitaldefiance-node-express-suite-mongo/src/__tests__/totp-controller.spec.ts`
    - Test each endpoint's success and error paths: 409 for setup when already enabled, 400 for confirm with no pending secret, 400 for invalid code, 409 for disable when not enabled, 401 for expired pending token on verify, 409 for reset when not enabled, 400 for reset with invalid code, success for reset with valid code returns new provisioning URI
    - _Requirements: 3.3, 4.3, 4.4, 5.3, 5.4, 6.4, 6.5, 15.1, 15.3, 15.4_

- [x] 8. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8.5. Add TOTP feature flag to environment and APP_CONFIG
  - [x] 8.5.1 Add `totpAvailable` to `IEnvironment` and `Environment` class
    - Add `totpAvailable: boolean` field to `IEnvironment` in `packages/digitaldefiance-node-express-suite/src/interfaces/environment.ts`
    - Parse `TOTP_AVAILABLE` env var in `packages/digitaldefiance-node-express-suite/src/environment.ts` (default `false`)
    - Add getter to `Environment` class
    - _Requirements: 16.1, 16.2_

  - [x] 8.5.2 Add `totpAvailable` to `APP_CONFIG` injection
    - In `packages/digitaldefiance-node-express-suite/src/routers/app.ts`, add `totpAvailable` to the `APP_CONFIG` JSON object, sourced from `locals` or the application environment
    - Add `totpAvailable?: boolean` to `IAppConfig` in `types/window.d.ts`
    - _Requirements: 16.3, 16.4_

  - [x] 8.5.3 Write unit tests for TOTP feature flag
    - Test: `TOTP_AVAILABLE=true` sets `totpAvailable` to `true`, absent env var defaults to `false`, `APP_CONFIG` includes `totpAvailable`
    - _Requirements: 16.1, 16.2, 16.3_

- [x] 9. Implement frontend AuthService TOTP methods
  - [x] 9.1 Add TOTP methods to `AuthService` in `express-suite-react-components`
    - In `src/services/authService.ts`, add `setupTotp()`, `confirmTotp(code)`, `disableTotp(code)`, `resetTotp(code)`, and `verifyTotpLogin(pendingTotpToken, code)` methods
    - `setupTotp`, `confirmTotp`, `disableTotp`, `resetTotp` use the authenticated API client
    - `verifyTotpLogin` uses the unauthenticated `apiClient` with the pending token in the `Authorization` header
    - All methods follow the existing error-handling pattern: catch errors, extract via `extractErrorMessage`, return `{ error: string }` on failure
    - Export updated types from `src/services/index.ts`
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 15.7_

  - [x] 9.2 Write property test: AuthService Error Extraction
    - **Property 11: AuthService Error Extraction**
    - For any TOTP-related AuthService method, when the backend returns a non-2xx response, the method must return `{ error: string }` and must not throw
    - Use `fast-check` with ≥100 iterations
    - **Validates: Requirements 11.5**

  - [x] 9.3 Write unit tests for AuthService TOTP methods
    - Create `packages/digitaldefiance-express-suite-react-components/src/services/__tests__/authService.totp.spec.ts`
    - Test each method calls the correct endpoint, returns correct shape on success, extracts error on failure
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5_

- [x] 10. Implement TotpSetupForm component
  - [x] 10.1 Create `TotpSetupForm` component
    - Create `packages/digitaldefiance-express-suite-react-components/src/components/TotpSetupForm.tsx`
    - Accept props: `provisioningUri`, `secret`, `onConfirm` callback, optional `labels`
    - Render QR code via `qrcode.react` (`<QRCodeSVG>`) from `provisioningUri` with descriptive `alt` attribute
    - Display raw base32 `secret` as a copyable fallback with label
    - Render 6-digit numeric `<TextField>` with `aria-label` for the confirmation code
    - Submit button calls `onConfirm(code)`, displays error messages via `aria-describedby`
    - Use MUI components and Formik/Yup validation matching existing component patterns (e.g., `BackupCodeLoginForm`)
    - Export from `src/components/index.ts`
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8_

  - [x] 10.2 Write unit tests for TotpSetupForm
    - Create `packages/digitaldefiance-express-suite-react-components/src/components/__tests__/TotpSetupForm.spec.tsx`
    - Test: renders QR code and secret, renders input with aria-label, calls onConfirm with code, displays error messages, accessibility attributes present
    - _Requirements: 9.1, 9.2, 9.4, 9.8_

- [x] 11. Implement TotpVerificationForm component
  - [x] 11.1 Create `TotpVerificationForm` component
    - Create `packages/digitaldefiance-express-suite-react-components/src/components/TotpVerificationForm.tsx`
    - Accept props: `pendingTotpToken`, `onSubmit` callback, optional `labels`
    - Render single 6-digit numeric `<TextField>` with `aria-label`
    - Submit button with loading state (`formik.isSubmitting`)
    - Error display with `aria-describedby` association
    - Calls `onSubmit(code, pendingTotpToken)` on form submission
    - Follow MUI + Formik + Yup pattern matching `BackupCodeLoginForm`
    - Export from `src/components/index.ts`
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7_

  - [x] 11.2 Write unit tests for TotpVerificationForm
    - Create `packages/digitaldefiance-express-suite-react-components/src/components/__tests__/TotpVerificationForm.spec.tsx`
    - Test: renders input and submit button, calls onSubmit with code and token, displays error messages, loading state, accessibility attributes
    - _Requirements: 8.2, 8.3, 8.4, 8.5, 8.7_

- [x] 12. Integrate TOTP into RegisterForm
  - [x] 12.1 Add TOTP setup step to `RegisterForm`
    - Add optional `enableTotpSetup?: boolean` (default `false`) and `onTotpSetupComplete?: () => void` props to `RegisterFormProps`
    - After successful registration, if `enableTotpSetup` is `true`, display a TOTP setup step rendering `TotpSetupForm`
    - Include a "Skip" button to proceed without TOTP
    - Call `AuthService.setupTotp()` to get provisioning URI and secret, render `TotpSetupForm` inline
    - On successful TOTP confirmation, call `onTotpSetupComplete` and proceed to existing post-registration flow
    - If `enableTotpSetup` is `false` or not provided, existing flow is unchanged (backward compatible)
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 14.3_

  - [x] 12.2 Write unit tests for RegisterForm TOTP integration
    - Test: TOTP step shown when `enableTotpSetup=true`, TOTP step skippable, no TOTP UI when prop not passed, `onTotpSetupComplete` called on success, error handling on failure
    - _Requirements: 7.1, 7.2, 7.4, 7.5, 14.3_

- [x] 13. Integrate TOTP into UserSettingsForm and LoginFormWrapper
  - [x] 13.1 Add TOTP management to `UserSettingsForm`
    - Add optional `totpEnabled?: boolean`, `onTotpSetup`, `onTotpConfirm`, `onTotpDisable`, and `onTotpReset` callback props to `UserSettingsFormProps`
    - When `totpEnabled` is provided, display TOTP status and management controls
    - When `totpEnabled` is `false`: render "Enable 2FA" button, clicking calls `onTotpSetup`, then renders `TotpSetupForm` inline
    - When `totpEnabled` is `true`: render "Disable 2FA" button and "Reset 2FA" button. "Disable" shows 6-digit code prompt, then calls `onTotpDisable`. "Reset" shows 6-digit code prompt, then calls `onTotpReset`, and on success renders `TotpSetupForm` inline with the new provisioning URI and secret
    - When `totpEnabled` is `undefined` (not passed): no TOTP controls rendered (backward compatible)
    - On successful TOTP setup confirmation, update displayed status to enabled and hide `TotpSetupForm`
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 14.5, 15.8_

  - [x] 13.2 Update `LoginFormWrapper` to handle pending TOTP token
    - In `src/wrappers/LoginFormWrapper.tsx`, detect `pendingTotpToken` in the login response
    - When present, render `TotpVerificationForm` instead of navigating to dashboard
    - Call `AuthService.verifyTotpLogin(pendingTotpToken, code)` on form submission
    - On success, proceed with normal post-login navigation
    - When no `pendingTotpToken`, existing flow is unchanged (backward compatible)
    - _Requirements: 6.3, 6.6, 8.1, 14.4_

  - [x] 13.3 Write unit tests for UserSettingsForm TOTP integration
    - Test: TOTP status displayed, "Enable 2FA" button when disabled, "Disable 2FA" button when enabled, "Reset 2FA" button when enabled, no TOTP controls when prop undefined, setup flow inline, disable flow with code prompt, reset flow with code prompt then setup form
    - _Requirements: 10.1, 10.2, 10.3, 10.6, 14.5, 15.8_

  - [x] 13.4 Write unit tests for LoginFormWrapper TOTP integration
    - Test: renders TotpVerificationForm when pendingTotpToken present, navigates to dashboard on successful TOTP verify, existing flow unchanged without pendingTotpToken
    - _Requirements: 6.3, 6.6, 14.4_

- [x] 14. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document using `fast-check`
- Unit tests validate specific examples and edge cases
- The implementation language is TypeScript throughout, matching the design document and existing codebase
- All new files follow existing project conventions: co-located tests, MUI + Formik + Yup for React components, Jest test runner with `fast-check` for PBT

- [x] 15. Add TOTP e2e tests to the starter scaffolding
  - [x] 15.1 Patch global setup to enable TOTP feature flag
    - In `packages/digitaldefiance-express-suite-starter/e2e/global-setup.ts`, add `TOTP_AVAILABLE=true` to the `.env` patch block (alongside PORT, DEV_DATABASE, API_DIST_DIR, REACT_DIST_DIR)
    - Also copy the patched `.env` to the API dist directory as already done for the main MERN stack
    - _Requirements: 16.2, 16.3_

  - [x] 15.2 Add `otplib` to starter e2e dev dependencies
    - In `packages/digitaldefiance-express-suite-starter/package.json`, add `otplib` as a dev dependency so e2e tests can generate valid TOTP codes
    - _Requirements: 2.3_

  - [x] 15.3 Create `totp.spec.ts` Playwright e2e test
    - Create `packages/digitaldefiance-express-suite-starter/e2e/src/totp.spec.ts`
    - **Setup**: Register a new test user via the API (POST /user/register), log in to get a JWT
    - **Enable TOTP**: Call POST /user/totp/setup via the API with the JWT to get `{ provisioningUri, secret }`. Navigate to the settings page, click "Enable 2FA", enter the TOTP code generated from the secret using `otplib`, confirm
    - **TOTP login flow**: Log out, navigate to login, submit credentials — verify `TotpVerificationForm` appears. Generate a valid TOTP code from the stored secret, enter it, verify navigation to dashboard
    - **Disable TOTP**: Navigate to settings, click "Disable 2FA", enter a valid TOTP code, verify status updates to disabled
    - _Requirements: 3.1, 4.1, 5.1, 6.1, 6.3, 8.1, 10.1, 10.2, 10.3, 10.6_
