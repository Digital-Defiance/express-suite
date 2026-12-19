# Design Document: TOTP Two-Factor Authentication

## Overview

This design adds optional TOTP (Time-based One-Time Password, RFC 6238) two-factor authentication to the express-suite platform. The feature is opt-in per account and spans three packages:

- **node-express-suite** — Core `TotpService` for secret generation, provisioning URI construction, and code verification; auth middleware updates to handle pending TOTP tokens; API response type extensions.
- **node-express-suite-mongo** — MongoDB schema extensions (`totpEnabled`, `totpSecret`, `totpPendingSecret`), `UserController` TOTP endpoints, `UserService` login flow modifications.
- **express-suite-react-components** — `TotpSetupForm` and `TotpVerificationForm` React components, `RegisterForm` and `UserSettingsForm` integration, `AuthService` TOTP methods.

### Key Design Decisions

1. **Pending TOTP Token**: Standard JWT with a `pendingTotp: true` claim and 10-minute expiry. No opaque server-side tokens or session store required. The auth middleware rejects pending tokens on all endpoints except `POST /user/totp/verify`.
2. **Registration timing**: TOTP setup is offered immediately after registration, before email verification. The step is skippable via an `enableTotpSetup` prop on `RegisterForm`.
3. **QR code library**: `qrcode.react` for client-side QR rendering from the provisioning URI string. No server-side image generation.
4. **TOTP library**: `otplib` (well-maintained, RFC 6238 compliant) for secret generation and code verification on the backend.
5. **Secret encryption**: TOTP secrets are encrypted at rest using the same ECIES `encryptData`/`decryptData` pattern used for `mnemonicRecovery`, leveraging the user's public/private key pair.
6. **Feature flag**: A server-side `TOTP_AVAILABLE` environment variable (default `false`) controls whether TOTP UI is shown in the frontend. It flows through `IEnvironment` → `APP_CONFIG` → `window.APP_CONFIG.totpAvailable`. Backend endpoints remain functional regardless of this flag.

---

## Architecture

```mermaid
graph TB
    subgraph "express-suite-react-components"
        TotpSetupForm["TotpSetupForm"]
        TotpVerificationForm["TotpVerificationForm"]
        RegisterForm["RegisterForm"]
        UserSettingsForm["UserSettingsForm"]
        LoginFormWrapper["LoginFormWrapper"]
        AuthServiceFE["AuthService"]
    end

    subgraph "node-express-suite"
        TotpService["TotpService"]
        AuthMiddleware["authenticateToken middleware"]
        ApiResponseTypes["IApiLoginResponse / IApiUserSettingsResponse"]
        ServiceContainer["ServiceContainer + ServiceKeys.TOTP"]
    end

    subgraph "node-express-suite-mongo"
        UserController["UserController (TOTP endpoints)"]
        UserService["UserService (login flow)"]
        UserSchema["createUserSchema (TOTP fields)"]
        JwtService["JwtService (pending token)"]
    end

    subgraph "suite-core-lib"
        IUserBase["IUserBase (TOTP fields)"]
    end

    TotpSetupForm -->|"onConfirm"| AuthServiceFE
    TotpVerificationForm -->|"onSubmit"| AuthServiceFE
    RegisterForm -->|"embeds"| TotpSetupForm
    UserSettingsForm -->|"embeds"| TotpSetupForm
    LoginFormWrapper -->|"renders on pendingTotpToken"| TotpVerificationForm

    AuthServiceFE -->|"HTTP"| UserController
    UserController -->|"uses"| UserService
    UserController -->|"uses"| TotpService
    UserController -->|"uses"| JwtService
    UserService -->|"reads/writes"| UserSchema
    AuthMiddleware -->|"checks pendingTotp claim"| UserController

    UserSchema -->|"implements"| IUserBase
    TotpService -->|"otplib"| TotpService
```

### Request Flow: Login with TOTP

```mermaid
sequenceDiagram
    participant Client
    participant AuthMiddleware
    participant UserController
    participant UserService
    participant JwtService
    participant TotpService

    Client->>UserController: POST /user/direct-challenge (credentials)
    UserController->>UserService: loginWithChallengeResponse(...)
    UserService->>UserService: Check totpEnabled on user doc
    alt totpEnabled = true
        UserService->>JwtService: signPendingTotpToken(userId)
        JwtService-->>UserService: pendingTotpToken (JWT with pendingTotp:true)
        UserService-->>UserController: { pendingTotpToken }
        UserController-->>Client: 200 { pendingTotpToken }
        Client->>UserController: POST /user/totp/verify { pendingTotpToken, code }
        UserController->>AuthMiddleware: Validate pendingTotpToken
        AuthMiddleware-->>UserController: userId from token
        UserController->>TotpService: decrypt & verify(totpSecret, code)
        TotpService-->>UserController: true
        UserController->>JwtService: signToken(userDoc)
        JwtService-->>UserController: full JWT
        UserController-->>Client: 200 { token, user }
    else totpEnabled = false
        UserService->>JwtService: signToken(userDoc)
        JwtService-->>UserService: full JWT
        UserService-->>UserController: { token, user }
        UserController-->>Client: 200 { token, user }
    end
```

---

## Components and Interfaces

### Package: suite-core-lib

#### IUserBase Extension

Add optional TOTP fields to the `IUserBase` interface in `src/interfaces/bases/user.ts`:

```typescript
export interface IUserBase<TID, TDate, TLanguage, TAccountStatus> extends ... {
  // ... existing fields ...

  /**
   * Whether TOTP 2FA is enabled for this account.
   */
  totpEnabled?: boolean;

  /**
   * TOTP secret encrypted with the user's ECIES public key.
   * Present only when totpEnabled is true.
   */
  totpSecret?: string;

  /**
   * Pending TOTP secret encrypted with the user's ECIES public key.
   * Present during setup flow before confirmation.
   */
  totpPendingSecret?: string;
}
```

All three fields are optional (`?`) to maintain backward compatibility with existing implementations.

### Package: node-express-suite

#### TotpService

New service at `src/services/totp.ts`. Encapsulates all TOTP logic using `otplib`.

```typescript
import { authenticator } from 'otplib';

export class TotpService {
  /**
   * Generate a cryptographically random TOTP secret (≥160 bits / 20 bytes, base32).
   */
  generateSecret(): string;

  /**
   * Build an otpauth:// provisioning URI for QR code generation.
   */
  generateProvisioningUri(secret: string, accountLabel: string, issuer: string): string;

  /**
   * Verify a 6-digit TOTP code against a secret.
   * Checks current window ±1 step to tolerate clock skew.
   * Returns boolean; never throws for invalid codes.
   */
  verifyCode(secret: string, code: string): boolean;
}
```

**Registration in ServiceContainer**: Add `ServiceKeys.TOTP = 'totp'` to `src/container/service-definitions.ts`. The `ApiRouter` in `node-express-suite-mongo` registers the `TotpService` instance.

#### Auth Middleware Update

Modify `authenticateToken` in `src/middlewares/authenticate-token.ts` to inspect the decoded JWT for a `pendingTotp: true` claim. When present:

- If the request path is `POST /user/totp/verify`, allow the request through (attach `userId` to `req`).
- For all other endpoints, return HTTP 401 with a message indicating TOTP verification is required.

The check occurs after successful JWT signature verification but before the `buildRequestUserDTO` call (since pending tokens lack role claims).

#### API Response Type Extensions

**`IApiLoginResponse`** (in `src/interfaces/api-responses/login-response.ts`):
```typescript
export interface IApiLoginResponse extends IApiMessageResponse {
  user?: IRequestUserDTO;       // optional when pendingTotpToken is returned
  token?: string;               // optional when pendingTotpToken is returned
  serverPublicKey?: string;     // optional when pendingTotpToken is returned
  pendingTotpToken?: string;    // present when TOTP verification is required
}
```

**`IApiUserSettingsResponse`** (in `src/interfaces/api-responses/user-settings-response.ts`):
```typescript
export interface IApiUserSettingsResponse extends IApiMessageResponse {
  settings: {
    // ... existing fields ...
    totpEnabled: boolean;
  };
}
```

**New `IApiTotpSetupResponse`**:
```typescript
export interface IApiTotpSetupResponse extends IApiMessageResponse {
  provisioningUri: string;
  secret: string;
}
```

### Package: node-express-suite-mongo

#### Schema Extension

Update `createUserSchema` in `src/schemas/user.ts` to add TOTP fields to the schema definition:

```typescript
totpEnabled: {
  type: Boolean,
  default: false,
  required: true,
},
totpSecret: {
  type: String,
  required: false,
},
totpPendingSecret: {
  type: String,
  required: false,
},
```

A Mongoose schema-level validation ensures that when `totpEnabled` is `true`, `totpSecret` must be present and non-empty.

#### JwtService Extension

Add a `signPendingTotpToken` method to `JwtService` in `src/services/jwt.ts`:

```typescript
public signPendingTotpToken(userId: string, jwtSecret: string): string {
  return sign(
    { userId, pendingTotp: true },
    jwtSecret,
    {
      algorithm: this.application.constants.JWT.ALGORITHM,
      allowInsecureKeySizes: false,
      expiresIn: 600, // 10 minutes
    },
  );
}
```

The pending token contains only `userId` and `pendingTotp: true` — no roles, no privilege claims.

#### UserService Login Flow Modification

In `UserService`, after successful primary credential verification (in `loginWithChallengeResponse`, `loginWithClientVerifiedChallenge`, `loginWithMnemonic`, `loginWithPassword`, and the backup code login flow), check `userDoc.totpEnabled`:

- If `true`: return `{ pendingTotpToken }` instead of the full JWT response.
- If `false`: proceed with existing flow unchanged.

The `tokenVerifiedResponse` helper in `UserController` is the central point where the JWT is issued and the login response is constructed. This is the ideal place to intercept and return a pending token instead.

#### UserController TOTP Endpoints

Add four new routes to `UserController` under the `/user/totp/` prefix:

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/user/totp/setup` | Full JWT | Generate pending secret, return provisioning URI + raw secret |
| POST | `/user/totp/confirm` | Full JWT | Verify code against pending secret, activate TOTP |
| POST | `/user/totp/disable` | Full JWT | Verify code against active secret, deactivate TOTP |
| POST | `/user/totp/reset` | Full JWT | Verify current code, generate new pending secret for re-setup |
| POST | `/user/totp/verify` | Pending TOTP Token | Verify TOTP code, issue full JWT |

**Endpoint details:**

**POST /user/totp/setup**
- Requires full JWT auth.
- If `totpEnabled` is already `true`, return 409.
- Generate new TOTP secret via `TotpService.generateSecret()`.
- Encrypt secret with user's ECIES public key via `member.encryptData()`.
- Store encrypted secret as `totpPendingSecret` on user document (overwrites any existing pending secret).
- Return `{ provisioningUri, secret }` (raw base32 secret, returned only this once).

**POST /user/totp/confirm**
- Requires full JWT auth.
- Validate `code` field is exactly 6 digits (`/^\d{6}$/`).
- If `totpPendingSecret` is absent, return 400.
- Decrypt `totpPendingSecret` via `member.decryptData()`.
- Verify code via `TotpService.verifyCode()`.
- If valid: move encrypted `totpPendingSecret` → `totpSecret`, set `totpEnabled = true`, clear `totpPendingSecret`. Return 200.
- If invalid: return 400, no state change.

**POST /user/totp/disable**
- Requires full JWT auth.
- Validate `code` field is exactly 6 digits.
- If `totpEnabled` is `false`, return 409.
- Decrypt `totpSecret` via `member.decryptData()`.
- Verify code via `TotpService.verifyCode()`.
- If valid: set `totpEnabled = false`, clear `totpSecret` and `totpPendingSecret`. Return 200.
- If invalid: return 400, no state change.

**POST /user/totp/verify**
- Accepts a pending TOTP token (validated by auth middleware's special-case path).
- Validate `code` field is exactly 6 digits.
- Load user by `userId` from the pending token.
- Decrypt `totpSecret` via `member.decryptData()`.
- Verify code via `TotpService.verifyCode()`.
- If valid: issue a full JWT via `JwtService.signToken()`. Return 200 with `{ token, user }`.
- If invalid: return 400.
- If pending token is expired/invalid: return 401 (handled by middleware).

**POST /user/totp/reset**
- Requires full JWT auth.
- Validate `code` field is exactly 6 digits.
- If `totpEnabled` is `false`, return 409 (user should use setup instead).
- Decrypt `totpSecret` via `member.decryptData()`.
- Verify code via `TotpService.verifyCode()` against the current secret.
- If invalid: return 400, no state change.
- If valid: generate a new TOTP secret via `TotpService.generateSecret()`.
- Encrypt the new secret with user's ECIES public key via `member.encryptData()`.
- Store encrypted secret as `totpPendingSecret` on user document (overwrites any existing pending secret).
- The existing `totpSecret` and `totpEnabled = true` remain unchanged — the current secret stays active for login verification until the new one is confirmed via `POST /user/totp/confirm`.
- Return `{ provisioningUri, secret, message }` (raw base32 secret of the new secret, returned only this once).

#### UserSettings Endpoint Update

Update the `getSettings` method in `UserController` to include `totpEnabled` in the settings response.

### Package: express-suite-react-components

#### TotpSetupForm Component

New component at `src/components/TotpSetupForm.tsx`.

```typescript
export interface TotpSetupFormProps {
  provisioningUri: string;
  secret: string;
  onConfirm: (code: string) => Promise<{ success: boolean } | { error: string }>;
  labels?: {
    title?: string;
    qrCodeAlt?: string;
    secretLabel?: string;
    codeLabel?: string;
    confirmButton?: string;
    errorMessage?: string;
  };
}
```

- Renders a QR code via `qrcode.react` (`<QRCodeSVG>`) from `provisioningUri`.
- Displays the raw base32 `secret` as a copyable fallback.
- Renders a 6-digit numeric `<TextField>` with `aria-label`.
- Submit button calls `onConfirm(code)`.
- Displays error messages associated with the input via `aria-describedby`.
- Uses MUI components and Formik/Yup validation, matching existing component patterns.

#### TotpVerificationForm Component

New component at `src/components/TotpVerificationForm.tsx`.

```typescript
export interface TotpVerificationFormProps {
  pendingTotpToken: string;
  onSubmit: (
    code: string,
    pendingTotpToken: string,
  ) => Promise<{ token: string; user: IRequestUserDTO } | { error: string }>;
  labels?: {
    title?: string;
    codeLabel?: string;
    submitButton?: string;
    errorMessage?: string;
  };
}
```

- Renders a single 6-digit numeric `<TextField>` with `aria-label`.
- Submit button with loading state (`formik.isSubmitting`).
- Error display with `aria-describedby` association.
- Calls `onSubmit(code, pendingTotpToken)` on form submission.
- Follows the same MUI + Formik + Yup pattern as `BackupCodeLoginForm`.

#### RegisterForm Integration

Add two optional props to `RegisterFormProps`:

```typescript
export interface RegisterFormProps {
  // ... existing props ...
  enableTotpSetup?: boolean;          // default false
  onTotpSetupComplete?: () => void;   // called after successful TOTP confirmation
}
```

After successful registration:
1. If `enableTotpSetup` is `true`, display a TOTP setup step (renders `TotpSetupForm`).
2. The step includes a "Skip" button to proceed without TOTP.
3. On successful TOTP confirmation, call `onTotpSetupComplete` and proceed to the existing post-registration flow.
4. If `enableTotpSetup` is `false` or not provided, the existing flow is unchanged.

The `RegisterForm` calls `AuthService.setupTotp()` to get the provisioning URI and secret, then renders `TotpSetupForm` inline.

#### UserSettingsForm Integration

Add an optional `totpEnabled` prop to `UserSettingsFormProps`:

```typescript
export interface UserSettingsFormProps {
  // ... existing props ...
  totpEnabled?: boolean;
  onTotpSetup?: () => Promise<{ provisioningUri: string; secret: string } | { error: string }>;
  onTotpConfirm?: (code: string) => Promise<{ success: boolean } | { error: string }>;
  onTotpDisable?: (code: string) => Promise<{ success: boolean } | { error: string }>;
  onTotpReset?: (code: string) => Promise<{ provisioningUri: string; secret: string } | { error: string }>;
}
```

- When `totpEnabled` is provided, display TOTP status and management controls.
- When `totpEnabled` is `false`: render an "Enable 2FA" button. Clicking it calls `onTotpSetup`, then renders `TotpSetupForm` inline.
- When `totpEnabled` is `true`: render a "Disable 2FA" button and a "Reset 2FA" button. "Disable" shows a 6-digit code prompt, then calls `onTotpDisable`. "Reset" shows a 6-digit code prompt, then calls `onTotpReset`, and on success renders `TotpSetupForm` inline with the new provisioning URI and secret.
- When `totpEnabled` is `undefined` (not passed): no TOTP controls are rendered (backward compatible).

#### LoginFormWrapper Integration

The `LoginFormWrapper` (or the consuming application's login page) detects `pendingTotpToken` in the login response and renders `TotpVerificationForm` instead of proceeding to the dashboard. This is handled at the wrapper/page level, not inside `LoginForm` itself, to keep `LoginForm` focused on credential entry.

#### AuthService TOTP Methods

Add four methods to `AuthService` in `src/services/authService.ts`:

```typescript
async setupTotp(): Promise<{ provisioningUri: string; secret: string } | { error: string }>;
async confirmTotp(code: string): Promise<{ success: boolean } | { error: string }>;
async disableTotp(code: string): Promise<{ success: boolean } | { error: string }>;
async resetTotp(code: string): Promise<{ provisioningUri: string; secret: string } | { error: string }>;
async verifyTotpLogin(
  pendingTotpToken: string,
  code: string,
): Promise<{ token: string; user: IRequestUserDTO } | { error: string }>;
```

All methods follow the existing error-handling pattern: catch Axios errors, extract human-readable messages via `extractErrorMessage`, return `{ error: string }` on failure.

`setupTotp`, `confirmTotp`, and `disableTotp` use the `authenticatedApiClient`. `verifyTotpLogin` uses the unauthenticated `apiClient` with the pending token passed in the `Authorization` header.

---

## Data Models

### User Document (MongoDB)

```typescript
{
  // ... existing fields ...
  totpEnabled: boolean;           // default: false, required: true
  totpSecret?: string;            // ECIES-encrypted base32 secret
  totpPendingSecret?: string;     // ECIES-encrypted base32 secret (during setup)
}
```

**Schema validation rule**: When `totpEnabled` is `true`, `totpSecret` must be present and non-empty. Implemented as a Mongoose schema-level validator.

### Pending TOTP Token (JWT)

```json
{
  "userId": "string",
  "pendingTotp": true,
  "iat": 1234567890,
  "exp": 1234568490
}
```

- Signed with the same JWT secret as full tokens.
- Algorithm matches `constants.JWT.ALGORITHM`.
- Expiry: 600 seconds (10 minutes).
- No `roles` claim. No privilege claims.

### API Request/Response Shapes

**POST /user/totp/setup** (Request: empty body, Response):
```json
{ "provisioningUri": "otpauth://totp/Issuer:user@example.com?secret=BASE32SECRET&issuer=Issuer", "secret": "BASE32SECRET", "message": "TOTP setup initiated" }
```

**POST /user/totp/confirm** (Request):
```json
{ "code": "123456" }
```

**POST /user/totp/disable** (Request):
```json
{ "code": "123456" }
```

**POST /user/totp/reset** (Request):
```json
{ "code": "123456" }
```
Response shape is identical to `POST /user/totp/setup`.

**POST /user/totp/verify** (Request, Authorization: Bearer <pendingTotpToken>):
```json
{ "code": "123456" }
```

**Login response when TOTP is required**:
```json
{ "pendingTotpToken": "eyJ...", "message": "TOTP verification required" }
```

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: TOTP Secret Minimum Entropy

*For any* generated TOTP secret, decoding it from base32 SHALL yield at least 20 bytes (160 bits) of data.

**Validates: Requirements 2.1**

### Property 2: Provisioning URI Validity

*For any* valid base32 TOTP secret, any non-empty account label, and any non-empty issuer string, the generated provisioning URI SHALL start with `otpauth://totp/`, contain the issuer parameter, and contain the account label.

**Validates: Requirements 2.2**

### Property 3: TOTP Code Round-Trip

*For any* valid TOTP secret, generating a code from that secret at the current timestamp and then verifying it against the same secret SHALL return `true`.

**Validates: Requirements 2.3, 2.6**

### Property 4: TOTP Verification Never Throws

*For any* valid TOTP secret and *any* string of exactly 6 digits, calling `verifyCode(secret, code)` SHALL return a boolean value and SHALL NOT throw an exception.

**Validates: Requirements 2.4, 2.7**

### Property 5: Code Format Validation

*For any* string that does not match the pattern `/^\d{6}$/`, the TOTP endpoints (confirm, disable, verify) SHALL reject the request with a validation error before reaching the verification logic.

**Validates: Requirements 4.6**

### Property 6: TOTP-Enabled Login Yields Pending Token

*For any* user with `totpEnabled = true`, after successful primary credential verification, the login response SHALL contain a `pendingTotpToken` field and SHALL NOT contain a full JWT `token` or `user` field.

**Validates: Requirements 6.1**

### Property 7: Non-TOTP Login Unchanged

*For any* user with `totpEnabled = false`, after successful primary credential verification, the login response SHALL contain a full JWT `token` and `user` field and SHALL NOT contain a `pendingTotpToken` field.

**Validates: Requirements 6.7, 14.1**

### Property 8: Pending Token Structure

*For any* generated pending TOTP token, decoding it SHALL reveal: (a) a `userId` string, (b) `pendingTotp` equal to `true`, (c) an expiry (`exp - iat`) of at most 600 seconds, and (d) no `roles` or other privilege claims.

**Validates: Requirements 6.2, 12.2, 12.5**

### Property 9: Pending Token Rejected on Protected Endpoints

*For any* protected API endpoint other than `POST /user/totp/verify`, a request bearing a valid pending TOTP token (with `pendingTotp: true`) SHALL be rejected with HTTP 401.

**Validates: Requirements 6.8, 12.1**

### Property 10: ECIES Encryption Round-Trip for TOTP Secret

*For any* generated TOTP secret, encrypting it with a user's ECIES public key via `member.encryptData()` and then decrypting with `member.decryptData()` SHALL yield the original base32 secret string.

**Validates: Requirements 13.1**

### Property 11: AuthService Error Extraction

*For any* TOTP-related `AuthService` method (`setupTotp`, `confirmTotp`, `disableTotp`, `verifyTotpLogin`), when the backend returns a non-2xx HTTP response, the method SHALL return an object with an `error` string extracted via `extractErrorMessage` and SHALL NOT throw an unhandled exception.

**Validates: Requirements 11.5**

---

## Error Handling

| Scenario | HTTP Status | Error Message | Recovery |
|----------|-------------|---------------|----------|
| TOTP setup when already enabled | 409 | "TOTP is already active" | User must disable or reset first |
| TOTP reset when not enabled | 409 | "TOTP is not currently active" | Use setup instead |
| TOTP reset with invalid code | 400 | "Invalid TOTP code" | Retry with correct code |
| TOTP confirm with no pending secret | 400 | "TOTP setup has not been initiated" | Call setup first |
| TOTP confirm with invalid code | 400 | "Invalid TOTP code" | Retry with correct code |
| TOTP disable when not enabled | 409 | "TOTP is not currently active" | No action needed |
| TOTP disable with invalid code | 400 | "Invalid TOTP code" | Retry with correct code |
| TOTP verify with invalid code | 400 | "Invalid TOTP code" | Retry with correct code |
| TOTP verify with expired pending token | 401 | "Token expired" | Re-authenticate with primary credentials |
| TOTP verify with invalid pending token | 401 | "Invalid token" | Re-authenticate |
| Pending token used on protected endpoint | 401 | "TOTP verification required" | Complete TOTP verification first |
| Code field not exactly 6 digits | 400 | Validation error | Submit a valid 6-digit code |
| ECIES decryption failure | 500 | "Internal server error" | Contact support; possible key mismatch |

All error responses follow the existing `IApiMessageResponse` pattern with a `message` field. The `AuthService` on the frontend extracts errors via `extractErrorMessage` and surfaces them to components.

---

## Testing Strategy

### Unit Tests

Unit tests cover specific examples, edge cases, and error conditions:

- **TotpService**: Secret generation length, provisioning URI format with specific inputs, verification with known valid/invalid codes, clock skew tolerance.
- **Schema validation**: `totpEnabled=true` without `totpSecret` fails validation, default values are correct, backward compatibility with no TOTP fields.
- **Pending token generation**: Token contains correct claims, expires at 10 minutes, no role claims.
- **Auth middleware**: Pending token rejected on protected endpoints, allowed on `/user/totp/verify`, full JWT still works normally.
- **Controller endpoints**: Each endpoint's success and error paths (409, 400, 401 responses).
- **React components**: `TotpSetupForm` renders QR code and secret, `TotpVerificationForm` renders input and handles errors, accessibility attributes present, loading states work.
- **AuthService methods**: Each method calls correct endpoint, error extraction works.

### Property-Based Tests

Property-based tests verify universal properties across many generated inputs. Use `fast-check` as the PBT library (already compatible with the Jest test runner used across the monorepo).

Each property test runs a minimum of 100 iterations and is tagged with a comment referencing the design property:

- **Feature: totp-2fa, Property 1**: Generate many secrets, verify each decodes to ≥20 bytes.
- **Feature: totp-2fa, Property 2**: Generate random secrets/labels/issuers, verify URI structure.
- **Feature: totp-2fa, Property 3**: Generate secrets, produce codes, verify round-trip.
- **Feature: totp-2fa, Property 4**: Generate secrets and random 6-digit strings, verify no exceptions.
- **Feature: totp-2fa, Property 5**: Generate random non-6-digit strings, verify validation rejection.
- **Feature: totp-2fa, Property 6**: Generate users with `totpEnabled=true`, verify pending token in login response.
- **Feature: totp-2fa, Property 7**: Generate users with `totpEnabled=false`, verify normal login response.
- **Feature: totp-2fa, Property 8**: Generate pending tokens, decode and verify structure.
- **Feature: totp-2fa, Property 9**: Generate pending tokens, attempt access on protected endpoints, verify 401.
- **Feature: totp-2fa, Property 10**: Generate secrets, encrypt/decrypt round-trip with ECIES mock.
- **Feature: totp-2fa, Property 11**: Mock non-2xx responses for each AuthService TOTP method, verify error extraction.

### Integration Tests

Integration tests verify end-to-end flows with a real MongoDB instance (using the existing test infrastructure):

- Full TOTP setup flow: setup → confirm → verify at login → disable.
- Login flow branching: TOTP-enabled user gets pending token, non-TOTP user gets full JWT.
- Registration with TOTP setup: register → setup → confirm → login with TOTP.
- Backward compatibility: existing tests pass without modification.

### Test Organization

Tests are co-located with their packages following existing conventions:
- `node-express-suite/src/services/__tests__/totp.spec.ts` — TotpService unit + property tests
- `node-express-suite/src/__tests__/totp-middleware.spec.ts` — Auth middleware TOTP tests
- `node-express-suite-mongo/src/__tests__/totp-controller.spec.ts` — Controller endpoint tests
- `node-express-suite-mongo/src/__tests__/totp-login-flow.spec.ts` — Login flow integration tests
- `express-suite-react-components/src/components/__tests__/TotpSetupForm.spec.tsx` — Component tests
- `express-suite-react-components/src/components/__tests__/TotpVerificationForm.spec.tsx` — Component tests
- `express-suite-react-components/src/services/__tests__/authService.totp.spec.ts` — AuthService TOTP method tests
