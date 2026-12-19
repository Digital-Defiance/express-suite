# Requirements Document

## Introduction

This feature adds optional, per-account TOTP (Time-based One-Time Password) two-factor authentication to the express-suite platform. TOTP 2FA is an industry-standard second factor (RFC 6238) compatible with authenticator apps such as Google Authenticator, Authy, and 1Password.

The feature spans three packages:

- **node-express-suite** — core TOTP service, API response types, and middleware hooks
- **node-express-suite-mongo** — MongoDB schema extensions, user document updates, controller endpoints, and service logic
- **express-suite-react-components** — React UI components for TOTP setup (during and after registration), TOTP verification at login, and TOTP management in user settings

TOTP 2FA is **opt-in per account**. Users who do not enable it experience no change to their existing login flow. When enabled, every login that would otherwise issue a JWT must first pass a TOTP verification step.

---

## Glossary

- **TOTP**: Time-based One-Time Password as defined by RFC 6238. A 6-digit code derived from a shared secret and the current Unix time, rotating every 30 seconds.
- **TOTP_Secret**: A base32-encoded random secret (≥ 160 bits / 20 bytes) shared between the server and the user's authenticator app.
- **TOTP_Service**: The backend service responsible for generating TOTP secrets, producing provisioning URIs, and verifying TOTP codes.
- **TOTP_Controller**: The Express controller that exposes TOTP-related API endpoints.
- **TOTP_Setup_Flow**: The multi-step UI process in which a user scans a QR code and confirms a valid TOTP code to activate 2FA on their account.
- **TOTP_Verification_Step**: The additional login step presented to users who have TOTP enabled, requiring a valid 6-digit code before a JWT is issued.
- **Provisioning_URI**: An `otpauth://totp/…` URI encoding the issuer, account label, and base32 secret, used to populate authenticator apps via QR code.
- **QR_Code**: A machine-readable image encoding the Provisioning_URI, rendered client-side from the URI string.
- **Recovery_Code**: An existing single-use backup code (already implemented) that can bypass TOTP when the authenticator app is unavailable.
- **UserDocument**: The Mongoose document type for the user collection, defined in `node-express-suite-mongo`.
- **UserService**: The existing service in `node-express-suite-mongo` that manages user lifecycle, authentication, and settings.
- **UserController**: The existing Express controller in `node-express-suite-mongo` that handles `/user/*` endpoints.
- **JWT**: JSON Web Token issued upon successful authentication.
- **Pending_TOTP_Token**: A short-lived, signed token issued after primary credential verification succeeds but before TOTP verification, used to carry the user's identity through the TOTP step without granting full access.
- **RegisterForm**: The existing React component in `express-suite-react-components` that handles user registration.
- **LoginForm**: The existing React component in `express-suite-react-components` that handles user login.
- **UserSettingsForm**: The existing React component in `express-suite-react-components` that handles user settings.
- **AuthService**: The existing frontend service in `express-suite-react-components` that communicates with the backend auth API.
- **Issuer**: The application name displayed in the authenticator app alongside the account label.

---

## Requirements

### Requirement 1: TOTP Secret Storage

**User Story:** As a platform operator, I want TOTP secrets stored securely in the user document, so that the server can verify TOTP codes without exposing the raw secret.

#### Acceptance Criteria

1. THE `UserDocument` SHALL include an optional `totpSecret` field that stores the base32-encoded TOTP_Secret encrypted with the user's public key (ECIES), using the same encryption pattern as `mnemonicRecovery`.
2. THE `UserDocument` SHALL include a boolean `totpEnabled` field (default `false`) that indicates whether TOTP 2FA is active for the account.
3. THE `UserDocument` SHALL include an optional `totpPendingSecret` field that stores a base32-encoded TOTP_Secret encrypted with the user's public key during the setup flow, before the user has confirmed a valid code.
4. WHEN `totpEnabled` is `false`, THE `UserDocument` SHALL allow `totpSecret` to be absent or null.
5. WHEN `totpEnabled` is `true`, THE `UserDocument` SHALL require `totpSecret` to be present and non-empty.
6. THE `createUserSchema` factory in `node-express-suite-mongo` SHALL be updated to include the `totpEnabled`, `totpSecret`, and `totpPendingSecret` fields with the constraints described above.
7. THE `IUserBase` interface in `suite-core-lib` SHALL be extended with optional `totpEnabled`, `totpSecret`, and `totpPendingSecret` fields so that all packages sharing the interface remain consistent.

---

### Requirement 2: TOTP Service

**User Story:** As a developer, I want a dedicated TOTP service, so that TOTP secret generation, provisioning URI construction, and code verification are encapsulated and reusable.

#### Acceptance Criteria

1. THE `TOTP_Service` SHALL generate a cryptographically random TOTP_Secret of at least 160 bits (20 bytes) encoded as base32.
2. WHEN given a TOTP_Secret, an account label, and an Issuer name, THE `TOTP_Service` SHALL produce a valid Provisioning_URI conforming to the `otpauth://totp/` scheme.
3. WHEN given a TOTP_Secret and a 6-digit code string, THE `TOTP_Service` SHALL verify the code against the current 30-second time window and the immediately adjacent windows (one step before and one step after) to tolerate clock skew.
4. WHEN a code is verified, THE `TOTP_Service` SHALL return a boolean result without throwing for invalid codes.
5. THE `TOTP_Service` SHALL use a well-maintained TOTP library (e.g., `otplib`) rather than a custom RFC 6238 implementation.
6. FOR ALL valid TOTP_Secrets, generating a code with the same secret and timestamp and then verifying it SHALL return `true` (round-trip property).
7. FOR ALL invalid 6-digit strings (wrong code, expired window), THE `TOTP_Service` SHALL return `false` from verification without throwing.

---

### Requirement 3: TOTP Setup Initiation Endpoint

**User Story:** As a user, I want to initiate TOTP setup from my account, so that I can receive a QR code to scan with my authenticator app.

#### Acceptance Criteria

1. WHEN an authenticated user sends a `POST /user/totp/setup` request, THE `TOTP_Controller` SHALL generate a new TOTP_Secret, encrypt it as `totpPendingSecret` on the user document, and return the Provisioning_URI and the raw base32 secret in the response.
2. THE `TOTP_Controller` SHALL require a valid JWT (auth middleware) on `POST /user/totp/setup`.
3. WHEN `totpEnabled` is already `true` for the requesting user, THE `TOTP_Controller` SHALL return HTTP 409 with an error message indicating TOTP is already active.
4. THE response from `POST /user/totp/setup` SHALL include a `provisioningUri` string and a `secret` string (base32).
5. THE `TOTP_Controller` SHALL NOT activate TOTP (`totpEnabled = true`) during setup initiation; activation occurs only after confirmation (Requirement 4).
6. WHEN `POST /user/totp/setup` is called while a pending secret already exists, THE `TOTP_Controller` SHALL overwrite the existing `totpPendingSecret` with a newly generated secret.

---

### Requirement 4: TOTP Setup Confirmation Endpoint

**User Story:** As a user, I want to confirm my TOTP setup by entering a valid code, so that 2FA is only activated when I have successfully configured my authenticator app.

#### Acceptance Criteria

1. WHEN an authenticated user sends a `POST /user/totp/confirm` request with a 6-digit `code` field, THE `TOTP_Controller` SHALL verify the code against the `totpPendingSecret` stored on the user document.
2. WHEN the code is valid, THE `TOTP_Controller` SHALL move `totpPendingSecret` to `totpSecret`, set `totpEnabled` to `true`, clear `totpPendingSecret`, and return HTTP 200 with a success message.
3. WHEN the code is invalid or expired, THE `TOTP_Controller` SHALL return HTTP 400 with an error message and SHALL NOT modify `totpEnabled` or `totpSecret`.
4. WHEN `totpPendingSecret` is absent on the user document, THE `TOTP_Controller` SHALL return HTTP 400 indicating that setup has not been initiated.
5. THE `TOTP_Controller` SHALL require a valid JWT (auth middleware) on `POST /user/totp/confirm`.
6. THE `code` field in the request body SHALL be validated as a string of exactly 6 digits before reaching the verification logic.

---

### Requirement 5: TOTP Disable Endpoint

**User Story:** As a user, I want to disable TOTP on my account, so that I can remove 2FA if I lose access to my authenticator app or no longer want it.

#### Acceptance Criteria

1. WHEN an authenticated user sends a `POST /user/totp/disable` request with a valid 6-digit `code` field, THE `TOTP_Controller` SHALL verify the code against the stored `totpSecret`.
2. WHEN the code is valid, THE `TOTP_Controller` SHALL set `totpEnabled` to `false`, clear `totpSecret`, clear `totpPendingSecret`, and return HTTP 200 with a success message.
3. WHEN the code is invalid, THE `TOTP_Controller` SHALL return HTTP 400 and SHALL NOT modify `totpEnabled` or `totpSecret`.
4. WHEN `totpEnabled` is `false` for the requesting user, THE `TOTP_Controller` SHALL return HTTP 409 indicating TOTP is not currently active.
5. THE `TOTP_Controller` SHALL require a valid JWT (auth middleware) on `POST /user/totp/disable`.

---

### Requirement 15: TOTP Reset (Atomic Re-Setup)

**User Story:** As a user with TOTP already enabled, I want to reset my TOTP secret to a new one (e.g., when switching to a new phone), so that I can reconfigure my authenticator app without a window where 2FA is disabled.

#### Acceptance Criteria

1. WHEN an authenticated user with `totpEnabled = true` sends a `POST /user/totp/reset` request with a valid 6-digit `code` field, THE `TOTP_Controller` SHALL verify the code against the current `totpSecret`.
2. WHEN the code is valid, THE `TOTP_Controller` SHALL generate a new TOTP_Secret, encrypt it as `totpPendingSecret` on the user document, and return the Provisioning_URI and the raw base32 secret in the response — identical to the setup response shape.
3. WHEN the code is invalid, THE `TOTP_Controller` SHALL return HTTP 400 and SHALL NOT modify any TOTP fields.
4. WHEN `totpEnabled` is `false` for the requesting user, THE `TOTP_Controller` SHALL return HTTP 409 indicating TOTP is not currently active (user should use setup instead).
5. THE `TOTP_Controller` SHALL require a valid JWT (auth middleware) on `POST /user/totp/reset`.
6. AFTER a successful reset initiation, THE user SHALL confirm the new secret via `POST /user/totp/confirm` (Requirement 4). Until confirmed, the existing `totpSecret` remains active for login verification.
7. THE `AuthService` SHALL expose a `resetTotp(code: string)` method that calls `POST /user/totp/reset` and returns `{ provisioningUri: string; secret: string }` on success or `{ error: string }` on failure.
8. THE `UserSettingsForm` SHALL render a "Reset 2FA" button when `totpEnabled` is `true`, alongside the existing "Disable 2FA" button. Clicking it SHALL prompt for the current TOTP code, then display the `TotpSetupForm` inline with the new provisioning URI and secret.

---

### Requirement 16: TOTP Feature Flag

**User Story:** As a platform operator, I want a server-side feature flag that controls whether TOTP 2FA is available, so that I can enable or disable the feature at the deployment level without code changes.

#### Acceptance Criteria

1. THE `IEnvironment` interface SHALL include a `totpAvailable: boolean` field (default `false`).
2. THE `Environment` class SHALL parse the `TOTP_AVAILABLE` environment variable (`'true'` or `'1'` → `true`, otherwise `false`).
3. THE `APP_CONFIG` object injected into the browser via `window.APP_CONFIG` SHALL include a `totpAvailable: boolean` field sourced from the server environment.
4. THE `IAppConfig` interface in `window.d.ts` SHALL include an optional `totpAvailable?: boolean` field.
5. WHEN `totpAvailable` is `false` (or absent), THE `RegisterForm` SHALL NOT display the TOTP setup step regardless of the `enableTotpSetup` prop.
6. WHEN `totpAvailable` is `false` (or absent), THE `UserSettingsForm` SHALL NOT display TOTP management controls regardless of the `totpEnabled` prop.
7. WHEN `totpAvailable` is `true`, THE components SHALL behave as specified in Requirements 7 and 10.
8. THE TOTP backend endpoints (`/user/totp/*`) SHALL remain functional regardless of the `totpAvailable` flag — the flag only controls frontend UI visibility.

---

### Requirement 6: TOTP Verification at Login

**User Story:** As a user with TOTP enabled, I want to be prompted for my TOTP code after entering my primary credentials, so that my account is protected by a second factor.

#### Acceptance Criteria

1. WHEN a user with `totpEnabled = true` successfully authenticates with primary credentials (password, mnemonic, direct challenge, or email challenge), THE `UserService` SHALL NOT issue a full JWT; instead, THE `UserService` SHALL issue a Pending_TOTP_Token.
2. THE Pending_TOTP_Token SHALL be a short-lived signed token (expiry ≤ 10 minutes) containing only the user's ID and a `pendingTotp: true` claim, and SHALL NOT grant access to protected endpoints.
3. WHEN a user sends a `POST /user/totp/verify` request with a valid Pending_TOTP_Token and a valid 6-digit `code`, THE `TOTP_Controller` SHALL verify the code against the user's `totpSecret` and, on success, issue a full JWT and return HTTP 200.
4. WHEN the code is invalid, THE `TOTP_Controller` SHALL return HTTP 400 and SHALL NOT issue a JWT.
5. WHEN the Pending_TOTP_Token is expired or invalid, THE `TOTP_Controller` SHALL return HTTP 401.
6. THE existing login response types (`IApiLoginResponse`) SHALL be extended to include an optional `pendingTotpToken` field so that clients can detect when the TOTP step is required.
7. WHEN a user with `totpEnabled = false` authenticates, THE login flow SHALL proceed exactly as before with no TOTP step.
8. THE auth middleware SHALL reject requests to protected endpoints that present a Pending_TOTP_Token in place of a full JWT.

---

### Requirement 7: TOTP Setup During Registration

**User Story:** As a new user, I want the option to set up TOTP 2FA immediately after completing registration, so that my account is secured from the first login.

#### Acceptance Criteria

1. WHEN registration completes successfully and the server returns a success response, THE `RegisterForm` SHALL display an optional TOTP setup step before directing the user to verify their email.
2. THE TOTP setup step during registration SHALL be skippable; WHEN the user chooses to skip, THE `RegisterForm` SHALL proceed to the existing post-registration flow (mnemonic display or email verification prompt) without activating TOTP.
3. WHEN the user chooses to set up TOTP during registration, THE `RegisterForm` SHALL call `POST /user/totp/setup` using the registration-issued session token (if available) or prompt the user to log in first.
4. THE `RegisterForm` SHALL accept an optional `enableTotpSetup` prop (boolean, default `false`) that controls whether the TOTP setup step is offered after registration.
5. THE `RegisterForm` SHALL accept an optional `onTotpSetupComplete` callback prop that is invoked when the user successfully confirms TOTP during the registration flow.
6. WHEN the TOTP setup step is displayed, THE `RegisterForm` SHALL render a QR code image (generated client-side from the Provisioning_URI) and a text field for the user to enter the 6-digit confirmation code.
7. WHEN the user submits a valid 6-digit code during the registration TOTP setup step, THE `RegisterForm` SHALL call `POST /user/totp/confirm` and, on success, display a confirmation message before proceeding.
8. IF the TOTP confirmation call fails, THEN THE `RegisterForm` SHALL display an error message and allow the user to retry without restarting registration.

---

### Requirement 8: TOTP Verification UI Component

**User Story:** As a user with TOTP enabled, I want a dedicated UI component to enter my TOTP code after primary login, so that the second-factor step is clear and accessible.

#### Acceptance Criteria

1. THE `express-suite-react-components` package SHALL export a `TotpVerificationForm` component that accepts a `pendingTotpToken` prop (string) and an `onSubmit` callback.
2. THE `TotpVerificationForm` SHALL render a single 6-digit numeric input field and a submit button.
3. WHEN the user submits the form, THE `TotpVerificationForm` SHALL call `onSubmit` with the entered code and the `pendingTotpToken`.
4. THE `TotpVerificationForm` SHALL display an error message when `onSubmit` returns an error result.
5. THE `TotpVerificationForm` SHALL display a loading state while the submission is in progress.
6. THE `TotpVerificationForm` SHALL accept optional `labels` prop for customizing button text, field label, title, and error messages, following the same pattern as `LoginForm` and `BackupCodeLoginForm`.
7. THE `TotpVerificationForm` SHALL be accessible: the 6-digit input SHALL have an appropriate `aria-label`, and error messages SHALL be associated with the input via `aria-describedby`.

---

### Requirement 9: TOTP Setup UI Component

**User Story:** As a user, I want a reusable TOTP setup component, so that the same setup experience can be embedded in both the registration flow and the user settings page.

#### Acceptance Criteria

1. THE `express-suite-react-components` package SHALL export a `TotpSetupForm` component that accepts a `provisioningUri` prop (string), a `secret` prop (string), and an `onConfirm` callback.
2. THE `TotpSetupForm` SHALL render a QR code image generated client-side from the `provisioningUri` using a QR code library (e.g., `qrcode.react`).
3. THE `TotpSetupForm` SHALL display the raw base32 `secret` as a fallback for users who cannot scan the QR code.
4. THE `TotpSetupForm` SHALL render a 6-digit numeric input field for the user to enter the confirmation code.
5. WHEN the user submits a 6-digit code, THE `TotpSetupForm` SHALL call `onConfirm` with the code.
6. THE `TotpSetupForm` SHALL display an error message when `onConfirm` returns an error result.
7. THE `TotpSetupForm` SHALL accept an optional `labels` prop for customizing all visible text, following the same pattern as other components in the package.
8. THE `TotpSetupForm` SHALL be accessible: the QR code image SHALL have a descriptive `alt` attribute, and the confirmation input SHALL have an appropriate `aria-label`.

---

### Requirement 10: TOTP Management in User Settings

**User Story:** As a user, I want to enable or disable TOTP from my account settings, so that I can manage my 2FA preference at any time after registration.

#### Acceptance Criteria

1. THE `UserSettingsForm` component SHALL display the current TOTP status (`totpEnabled`) when the user's settings are loaded.
2. WHEN `totpEnabled` is `false`, THE `UserSettingsForm` SHALL render an "Enable 2FA" button that initiates the TOTP setup flow by calling `POST /user/totp/setup`.
3. WHEN `totpEnabled` is `true`, THE `UserSettingsForm` SHALL render a "Disable 2FA" button that initiates the TOTP disable flow.
4. WHEN the user clicks "Enable 2FA", THE `UserSettingsForm` SHALL display the `TotpSetupForm` component inline with the Provisioning_URI and secret returned from `POST /user/totp/setup`.
5. WHEN the user successfully confirms TOTP setup from settings, THE `UserSettingsForm` SHALL update the displayed TOTP status to enabled and hide the `TotpSetupForm`.
6. WHEN the user clicks "Disable 2FA", THE `UserSettingsForm` SHALL prompt for a 6-digit TOTP code and call `POST /user/totp/disable` on submission.
7. THE `UserSettingsForm` SHALL accept an optional `totpEnabled` prop (boolean) to receive the current TOTP status from the parent.
8. THE `IApiUserSettingsResponse` interface SHALL be extended to include a `totpEnabled` boolean field so that the settings endpoint returns the current TOTP status.

---

### Requirement 11: AuthService TOTP Methods

**User Story:** As a frontend developer, I want the `AuthService` to expose TOTP-related API calls, so that components can interact with the TOTP endpoints without duplicating HTTP logic.

#### Acceptance Criteria

1. THE `AuthService` SHALL expose a `setupTotp()` method that calls `POST /user/totp/setup` using the authenticated API client and returns `{ provisioningUri: string; secret: string }` on success or `{ error: string }` on failure.
2. THE `AuthService` SHALL expose a `confirmTotp(code: string)` method that calls `POST /user/totp/confirm` and returns `{ success: boolean }` on success or `{ error: string }` on failure.
3. THE `AuthService` SHALL expose a `disableTotp(code: string)` method that calls `POST /user/totp/disable` and returns `{ success: boolean }` on success or `{ error: string }` on failure.
4. THE `AuthService` SHALL expose a `verifyTotpLogin(pendingTotpToken: string, code: string)` method that calls `POST /user/totp/verify` and returns `{ token: string; user: IRequestUserDTO }` on success or `{ error: string }` on failure.
5. WHEN any TOTP API call receives a non-2xx HTTP response, THE `AuthService` SHALL extract and return a human-readable error string using the existing `extractErrorMessage` helper.
6. FOR ALL TOTP methods, THE `AuthService` SHALL follow the same error-handling pattern as existing methods (`register`, `backupCodeLogin`, etc.).

---

### Requirement 12: Pending TOTP Token Security

**User Story:** As a platform operator, I want the Pending_TOTP_Token to be strictly scoped, so that a partially authenticated session cannot access protected resources.

#### Acceptance Criteria

1. THE auth middleware in `node-express-suite` SHALL inspect the JWT claims and, WHEN `pendingTotp: true` is present, SHALL reject the request with HTTP 401 for all endpoints except `POST /user/totp/verify`.
2. THE Pending_TOTP_Token SHALL expire within 10 minutes of issuance.
3. THE `TOTP_Controller` SHALL validate the Pending_TOTP_Token signature using the same JWT secret as full tokens.
4. WHEN a Pending_TOTP_Token is used to call `POST /user/totp/verify` and the TOTP code is valid, THE `TOTP_Controller` SHALL issue a new full JWT and SHALL NOT reuse or extend the Pending_TOTP_Token.
5. THE Pending_TOTP_Token SHALL NOT contain role information or any privilege claims.

---

### Requirement 13: TOTP Secret Encryption at Rest

**User Story:** As a platform operator, I want TOTP secrets stored encrypted in the database, so that a database breach does not directly expose TOTP secrets.

#### Acceptance Criteria

1. THE `TOTP_Service` SHALL encrypt the raw base32 TOTP_Secret with the user's ECIES public key before storing it in `totpSecret` or `totpPendingSecret`, using the same `encryptData` method used for `mnemonicRecovery`.
2. WHEN the `TOTP_Service` needs to verify a TOTP code, THE `TOTP_Service` SHALL decrypt `totpSecret` using the user's private key (available via the ECIES member object) before passing it to the TOTP verification function.
3. THE raw base32 TOTP_Secret SHALL NOT be logged, included in error messages, or returned in any API response after the initial setup response.
4. THE initial setup response (`POST /user/totp/setup`) SHALL return the raw base32 secret exactly once so the user can manually enter it into their authenticator app; subsequent API calls SHALL NOT return the secret.

---

### Requirement 14: Backward Compatibility

**User Story:** As a developer integrating the suite, I want existing authentication flows to be unaffected by the TOTP feature, so that applications that do not use TOTP require no changes.

#### Acceptance Criteria

1. WHEN `totpEnabled` is `false` on a user document, THE login endpoints SHALL behave identically to their pre-TOTP behavior and SHALL NOT include `pendingTotpToken` in the response.
2. THE `createUserSchema` factory SHALL remain backward compatible: existing callers that do not pass TOTP-related options SHALL receive a schema with `totpEnabled` defaulting to `false` and `totpSecret` absent.
3. THE `RegisterForm` component SHALL remain backward compatible: existing callers that do not pass `enableTotpSetup` SHALL see no TOTP UI.
4. THE `LoginForm` component SHALL remain backward compatible: existing callers SHALL see no TOTP UI unless the login response includes a `pendingTotpToken`.
5. THE `UserSettingsForm` component SHALL remain backward compatible: existing callers that do not pass `totpEnabled` SHALL render without TOTP controls.
6. THE `IUserBase` interface extensions for TOTP fields SHALL be optional (`?`) so that existing implementations of the interface are not broken.
