# Design Document: User-Provided Mnemonic

## Overview

This feature extends the existing registration flow to optionally accept a user-provided BIP39 mnemonic phrase. Today, `UserService.newUser` always generates a new mnemonic via `BackendMember.newMember()` in a retry loop until a unique one is found. This design introduces a parallel path: when the client supplies a mnemonic, the backend validates its format against `MnemonicRegex`, checks HMAC-based uniqueness via `MnemonicService`, and uses the `forceMnemonic` parameter already supported by `BackendMember.newMember()` to derive the user's cryptographic identity deterministically.

On the frontend, the `RegisterForm` gains an optional, toggle-revealed mnemonic input with client-side regex validation. `AuthService.register` and `AuthProvider.register` are extended with an optional `mnemonic` parameter that flows through to the backend POST body.

### Key Design Decisions

1. **Reuse `forceMnemonic`**: `Member.newMember()` already accepts an optional `forceMnemonic` parameter. The user-provided mnemonic is passed directly through this parameter, avoiding any new cryptographic code paths.
2. **Validation layering**: Format validation happens at three layers — client-side Yup regex, express-validator middleware, and `MnemonicService.addMnemonic` — providing defense in depth.
3. **New i18n error key**: A new `SuiteCoreStringKey.Validation_MnemonicInUse` translatable key is introduced for uniqueness collision errors, keeping error messages internationalized.
4. **Hidden by default**: The mnemonic input is behind a toggle to avoid confusing standard users.

## Architecture

The change touches three layers of the existing architecture:

```mermaid
sequenceDiagram
    participant UI as RegisterForm
    participant AS as AuthService
    participant UC as UserController
    participant US as UserService
    participant MS as MnemonicService
    participant BM as BackendMember

    UI->>AS: register(username, email, tz, pw?, mnemonic?)
    AS->>UC: POST /user/register {username, email, timezone, password?, mnemonic?}
    UC->>UC: Zod schema parse (mnemonic optional string)
    UC->>UC: express-validator (mnemonic matches MnemonicRegex if present)
    UC->>US: newUser(..., mnemonic?)
    
    alt mnemonic provided
        US->>US: trim & validate against MnemonicRegex
        US->>MS: mnemonicExists(mnemonic, session)
        MS-->>US: boolean
        alt mnemonic already exists
            US-->>UC: throw TranslatableSuiteError(Validation_MnemonicInUse)
        end
        US->>BM: newMember(eciesService, ..., forceMnemonic=mnemonic)
    else no mnemonic
        US->>BM: newMember(eciesService, ...) [existing retry loop]
    end
    
    BM-->>US: {member, mnemonic}
    US->>MS: addMnemonic(mnemonic, session)
    US->>US: wrap key, encrypt backup codes, save user doc
    US-->>UC: {user, mnemonic, backupCodes}
    UC-->>AS: 201 {message, mnemonic, backupCodes}
    AS-->>UI: {success, message, mnemonic}
```

### Affected Packages

| Package | Files Modified |
|---------|---------------|
| `digitaldefiance-node-express-suite` | `controllers/user.ts`, `services/user.ts` |
| `digitaldefiance-suite-core-lib` | `enumerations/suite-core-string-key.ts`, string files (`en-US.ts`, `en-GB.ts`, etc.) |
| `digitaldefiance-express-suite-react-components` | `components/RegisterForm.tsx`, `services/authService.ts`, `contexts/AuthProvider.tsx`, `wrappers/RegisterFormWrapper.tsx` |

## Components and Interfaces

### Backend Changes

#### 1. RegisterSchema (Zod) — `controllers/user.ts`

Add optional `mnemonic` field:

```typescript
const RegisterSchema = z.object({
  username: z.string(),
  email: z.string(),
  timezone: z.string(),
  password: z.string().min(8).optional(),
  mnemonic: z.string().min(1).optional(),
});
```

#### 2. Express-validator chain — `controllers/user.ts`

Add optional mnemonic validation to the `@Post('/register')` validation array:

```typescript
body('mnemonic')
  .optional()
  .isString()
  .trim()
  .matches(constants.MnemonicRegex)
  .withMessage(
    getSuiteCoreTranslation(
      SuiteCoreStringKey.Validation_MnemonicRegex,
      undefined,
      validationLanguage,
    ),
  ),
```

#### 3. UserController.register — `controllers/user.ts`

Extract `mnemonic` from validated fields and pass to `UserService.newUser`:

```typescript
async ({ username, email, timezone, password, mnemonic }) => {
  // ... existing validation ...
  const { user, mnemonic: resultMnemonic, backupCodes } =
    await this.userService.newUser(
      this.systemUser,
      { username: username.trim(), email: email.trim(), timezone },
      undefined,
      undefined,
      sess,
      this.application.environment.debug,
      password as string | undefined,
      mnemonic as string | undefined,  // new parameter
    );
  // ... rest unchanged, use resultMnemonic in response ...
}
```

#### 4. UserService.newUser — `services/user.ts`

Add `mnemonic?: string` parameter. When provided:
- Trim and validate against `MnemonicRegex`
- Check uniqueness via `MnemonicService.mnemonicExists`
- If collision, throw `TranslatableSuiteError(SuiteCoreStringKey.Validation_MnemonicInUse)`
- Pass as `forceMnemonic` to `BackendMember.newMember`
- Skip the existing retry loop

When not provided, the existing retry-loop logic remains unchanged.

```typescript
public async newUser(
  systemUser: BackendMember<TID>,
  userData: ICreateUserBasics,
  createdBy?: TID,
  newUserId?: TID,
  session?: ClientSession,
  debug = false,
  password?: string,
  mnemonic?: string,  // new parameter
): Promise<{ user: UserDocument<TLanguage, TID>; mnemonic: string; backupCodes: Array<string>; password?: string }> {
```

#### 5. New i18n key — `suite-core-lib`

Add `Validation_MnemonicInUse` to `SuiteCoreStringKey` enum and all language string files:

```typescript
Validation_MnemonicInUse = 'validation_mnemonicInUse',
```

English: `"This mnemonic is already in use"`

### Frontend Changes

#### 6. AuthService.register — `services/authService.ts`

Add optional `mnemonic` parameter:

```typescript
async register(
  username: string,
  email: string,
  timezone: string,
  password?: string,
  mnemonic?: string,
): Promise<...> {
  const response = await this.apiClient.post<RegisterResponse>(
    '/user/register',
    {
      username, email, timezone,
      ...(password ? { password } : {}),
      ...(mnemonic ? { mnemonic } : {}),
    }
  );
  // ... rest unchanged ...
}
```

#### 7. AuthProvider.register — `contexts/AuthProvider.tsx`

Extend the `register` function signature in `AuthContextData` interface and implementation:

```typescript
register: (
  username: string,
  email: string,
  timezone: string,
  password?: string,
  mnemonic?: string,
) => Promise<...>;
```

#### 8. RegisterForm — `components/RegisterForm.tsx`

- Add `mnemonic` to `RegisterFormValues` interface
- Add `showMnemonicInput` toggle state (hidden by default)
- Add collapsible mnemonic `TextField` with client-side `MnemonicRegex` Yup validation
- Add `mnemonic` to `labels` prop type
- Include `mnemonic` in form submission values when populated

#### 9. RegisterFormWrapper — `wrappers/RegisterFormWrapper.tsx`

Pass `mnemonic` from form values through to `AuthProvider.register`:

```typescript
const result = await register(
  values.username,
  values.email,
  values.timezone || 'UTC',
  values.password,
  values.mnemonic,
);
```

## Data Models

### No new collections or documents

The existing `MnemonicDocument` (storing only the HMAC) is reused as-is. The user-provided mnemonic follows the same HMAC storage path as server-generated mnemonics.

### Modified Interfaces

#### RegisterFormValues (frontend)

```typescript
export interface RegisterFormValues {
  username: string;
  email: string;
  timezone: string;
  password?: string;
  confirmPassword?: string;
  directChallenge?: boolean;
  mnemonic?: string;  // new
  [key: string]: string | boolean | undefined;
}
```

#### RegisterSchema (backend Zod)

```typescript
const RegisterSchema = z.object({
  username: z.string(),
  email: z.string(),
  timezone: z.string(),
  password: z.string().min(8).optional(),
  mnemonic: z.string().min(1).optional(),  // new
});
```

#### UserService.newUser signature

```typescript
public async newUser(
  systemUser: BackendMember<TID>,
  userData: ICreateUserBasics,
  createdBy?: TID,
  newUserId?: TID,
  session?: ClientSession,
  debug?: boolean,
  password?: string,
  mnemonic?: string,  // new
): Promise<{...}>
```

#### SuiteCoreStringKey enum

```typescript
Validation_MnemonicInUse = 'validation_mnemonicInUse',
```


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: RegisterSchema accepts optional mnemonic correctly

*For any* registration payload, the Zod `RegisterSchema` should accept the payload when the `mnemonic` field is absent or is a non-empty string, and should reject the payload when `mnemonic` is present but is an empty string.

**Validates: Requirements 1.1, 1.3**

### Property 2: Mnemonic format validation against MnemonicRegex

*For any* string, the registration service should accept it as a valid mnemonic if and only if it matches the `MnemonicRegex` pattern (12, 15, 18, 21, or 24 words). When the string does not match, the service should throw a `TranslatableSuiteError` with key `Validation_MnemonicRegex`.

**Validates: Requirements 2.1, 2.2**

### Property 3: Whitespace trimming before validation

*For any* valid BIP39 mnemonic phrase, padding it with arbitrary leading and/or trailing whitespace should still pass format validation after the service trims it. The trimmed result should equal the original mnemonic.

**Validates: Requirements 2.3**

### Property 4: HMAC determinism

*For any* valid mnemonic, computing the HMAC via `MnemonicService.getMnemonicHmac` twice with the same secret should produce identical hex strings. Different mnemonics should produce different HMACs (collision resistance).

**Validates: Requirements 3.1**

### Property 5: Uniqueness collision detection

*For any* valid mnemonic, if the mnemonic's HMAC already exists in the mnemonic collection, then attempting to register with that mnemonic should be rejected with a `TranslatableSuiteError` using key `Validation_MnemonicInUse`.

**Validates: Requirements 3.2**

### Property 6: Deterministic key derivation round-trip

*For any* valid BIP39 mnemonic, creating a `BackendMember` via `newMember(eciesService, ..., forceMnemonic=mnemonic)` should produce the same public key as creating one via `Member.fromMnemonic(mnemonic, ...)`. Additionally, the mnemonic returned in the registration result should equal the user-provided mnemonic.

**Validates: Requirements 4.1, 4.2**

### Property 7: Registration invariants preserved with user-provided mnemonic

*For any* valid registration with a user-provided mnemonic, the result should always include non-empty backup codes. Furthermore, if a password is also provided, the resulting user document should have a non-null `passwordWrappedPrivateKey`.

**Validates: Requirements 4.3, 4.4**

### Property 8: Client-side mnemonic Yup validation matches MnemonicRegex

*For any* string, the client-side Yup validation schema for the mnemonic field should accept the string if and only if it matches `Constants.MnemonicRegex`. This ensures client and server validation are consistent.

**Validates: Requirements 5.3**

### Property 9: Mnemonic included in POST request body

*For any* non-empty mnemonic string passed to `AuthService.register`, the resulting POST request body to `/user/register` should contain a `mnemonic` field equal to that string. When no mnemonic is provided, the request body should not contain a `mnemonic` field.

**Validates: Requirements 6.2**

## Error Handling

### Backend Error Scenarios

| Scenario | Error Type | HTTP Status | Error Key |
|----------|-----------|-------------|-----------|
| Mnemonic fails MnemonicRegex | `TranslatableSuiteError` | 400 | `Validation_MnemonicRegex` |
| Mnemonic HMAC already exists | `TranslatableSuiteError` | 409 | `Validation_MnemonicInUse` (new) |
| Empty mnemonic string | Zod validation error | 400 | Standard Zod error |
| Mnemonic + invalid password | `InvalidNewPasswordError` | 400 | Existing password error |

### Error Flow

1. **Zod schema layer**: Rejects empty strings via `z.string().min(1).optional()`. Returns standard Zod validation error.
2. **Express-validator layer**: Rejects strings not matching `MnemonicRegex`. Returns express-validator error with `Validation_MnemonicRegex` message.
3. **UserService layer**: Performs trim + regex check as defense-in-depth. Throws `TranslatableSuiteError(Validation_MnemonicRegex)`.
4. **MnemonicService layer**: Checks HMAC uniqueness. When `UserService` detects collision, throws `TranslatableSuiteError(Validation_MnemonicInUse)`.

### Frontend Error Display

- Format errors: Displayed inline on the mnemonic `TextField` via Formik's `errors.mnemonic` / `apiErrors.mnemonic`.
- Uniqueness errors: The backend returns an error with `errorType` or field mapping. The `RegisterForm` maps this to the mnemonic field and displays the translated collision message.
- The `RegisterFormWrapper` catches errors from `register()` and the form's `onSubmit` handler maps backend error responses to field-level `apiErrors`.

### New i18n Strings

The `Validation_MnemonicInUse` key must be added to all language files:

| Language | Translation |
|----------|------------|
| en-US | "This mnemonic is already in use" |
| en-GB | "This mnemonic is already in use" |
| de | "Diese Mnemonik wird bereits verwendet" |
| es | "Este mnemónico ya está en uso" |
| fr | "Ce mnémonique est déjà utilisé" |
| ja | "このニーモニックはすでに使用されています" |
| uk | "Ця мнемоніка вже використовується" |
| zh-CN | "此助记词已被使用" |

## Testing Strategy

### Dual Testing Approach

This feature requires both unit tests and property-based tests for comprehensive coverage.

### Property-Based Testing

**Library**: `fast-check` (already available in `node_modules/fast-check`)

**Configuration**: Each property test runs a minimum of 100 iterations.

**Tag format**: Each test is tagged with a comment: `Feature: user-provided-mnemonic, Property {number}: {property_text}`

| Property | Test Location | Generator Strategy |
|----------|--------------|-------------------|
| Property 1: Schema validation | `tests/controllers/user-register-schema.pbt.spec.ts` | Generate random objects with/without mnemonic field, empty strings, valid strings |
| Property 2: Format validation | `tests/services/mnemonic-format.pbt.spec.ts` | Generate random strings, valid 12/15/18/21/24-word phrases, invalid word counts |
| Property 3: Whitespace trimming | `tests/services/mnemonic-format.pbt.spec.ts` | Generate valid mnemonics padded with random whitespace |
| Property 4: HMAC determinism | `tests/services/mnemonic-hmac.pbt.spec.ts` | Generate random valid mnemonics, compute HMAC twice |
| Property 5: Uniqueness collision | `tests/services/mnemonic-hmac.pbt.spec.ts` | Generate random mnemonics, insert then re-check |
| Property 6: Key derivation round-trip | `tests/services/user-mnemonic-derivation.pbt.spec.ts` | Generate valid BIP39 mnemonics via `bip39.generateMnemonic()` |
| Property 7: Registration invariants | `tests/services/user-mnemonic-derivation.pbt.spec.ts` | Generate valid registrations with/without password |
| Property 8: Client Yup validation | `tests/components/register-form-mnemonic.pbt.spec.ts` | Generate random strings, validate against Yup schema |
| Property 9: POST body inclusion | `tests/services/auth-service-mnemonic.pbt.spec.ts` | Generate random mnemonic strings, mock axios |

### Unit Tests (Examples and Edge Cases)

| Test | Type | Description |
|------|------|-------------|
| Schema accepts valid payload with mnemonic | Example | Specific valid 12-word mnemonic in payload |
| Schema accepts valid payload without mnemonic | Example | Standard registration without mnemonic field |
| Server-generated mnemonic when none provided | Example (Req 1.2) | Call newUser without mnemonic, verify result has valid mnemonic |
| Transaction consistency | Example (Req 3.3) | Verify HMAC stored in same session as user doc |
| Toggle reveals mnemonic input | Example (Req 5.1, 5.2) | Render RegisterForm, click toggle, verify input appears |
| Form submission includes mnemonic | Example (Req 5.4) | Fill mnemonic field, submit, verify onSubmit receives it |
| Custom label via labels prop | Example (Req 5.5) | Render with custom mnemonic label, verify rendered text |
| AuthProvider passes mnemonic through | Example (Req 6.3) | Call register with mnemonic, verify AuthService called with it |
| RegisterFormWrapper passes mnemonic | Example (Req 6.4) | Submit form with mnemonic, verify register called with it |
| Format error displayed on field | Example (Req 7.1) | Mock backend format error, verify field error shown |
| Collision error displayed | Example (Req 7.2) | Mock backend collision error, verify error message shown |
| Collision uses translatable key | Example (Req 7.3) | Verify error thrown uses SuiteCoreStringKey.Validation_MnemonicInUse |
