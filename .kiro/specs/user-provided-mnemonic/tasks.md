# Implementation Plan: User-Provided Mnemonic

## Overview

Extend the registration flow across backend, frontend, and i18n to optionally accept a user-provided BIP39 mnemonic. The backend validates format, checks HMAC uniqueness, and uses `forceMnemonic` on `BackendMember.newMember()`. The frontend adds a toggle-revealed mnemonic input to `RegisterForm` and threads the value through `AuthService` and `AuthProvider`. A new `Validation_MnemonicInUse` i18n key supports translatable collision errors.

## Tasks

- [x] 1. Add i18n key and translations for mnemonic-in-use error
  - [x] 1.1 Add `Validation_MnemonicInUse` to `SuiteCoreStringKey` enum
    - Add `Validation_MnemonicInUse = 'validation_mnemonicInUse'` to `packages/digitaldefiance-suite-core-lib/src/enumerations/suite-core-string-key.ts`
    - Place it alphabetically near `Validation_MnemonicRegex`
    - _Requirements: 7.3_
  - [x] 1.2 Add translations to all language string files
    - Add `[SuiteCoreStringKey.Validation_MnemonicInUse]` entry to each language file in `packages/digitaldefiance-suite-core-lib/src/strings/`:
      - `en-US.ts`: "This mnemonic is already in use"
      - `en-GB.ts`: "This mnemonic is already in use"
      - `de.ts`: "Diese Mnemonik wird bereits verwendet"
      - `es.ts`: "Este mnemónico ya está en uso"
      - `fr.ts`: "Ce mnémonique est déjà utilisé"
      - `ja.ts`: "このニーモニックはすでに使用されています"
      - `uk.ts`: "Ця мнемоніка вже використовується"
      - `zh-CN.ts`: "此助记词已被使用"
    - Also add the key to the mock in `packages/digitaldefiance-express-suite-react-components/tests/__mocks__/suite-core-lib.ts`
    - _Requirements: 7.3_

- [x] 2. Extend backend registration to accept and validate user-provided mnemonic
  - [x] 2.1 Add optional `mnemonic` field to `RegisterSchema` and express-validator chain in `UserController`
    - In `packages/digitaldefiance-node-express-suite/src/controllers/user.ts`:
      - Add `mnemonic: z.string().min(1).optional()` to the Zod `RegisterSchema`
      - Add `body('mnemonic').optional().isString().trim().matches(constants.MnemonicRegex).withMessage(...)` to the register validation array
    - Extract `mnemonic` from validated fields in the `register` method and pass it to `this.userService.newUser()`
    - _Requirements: 1.1, 1.3, 2.1, 2.2_

  - [x] 2.2 Add `mnemonic` parameter to `UserService.newUser` and implement validation/uniqueness logic
    - In `packages/digitaldefiance-node-express-suite/src/services/user.ts`:
      - Add `mnemonic?: string` as the last parameter of `newUser()`
      - When `mnemonic` is provided:
        - Trim whitespace from the mnemonic
        - Validate against `this.application.constants.MnemonicRegex`; if invalid, throw `TranslatableSuiteError(SuiteCoreStringKey.Validation_MnemonicRegex)`
        - Call `this.mnemonicService.mnemonicExists(trimmedMnemonic, sess)` to check uniqueness
        - If exists, throw `TranslatableSuiteError(SuiteCoreStringKey.Validation_MnemonicInUse)`
        - Pass mnemonic as `forceMnemonic` to `BackendMember.newMember()`, bypassing the existing retry loop
      - When `mnemonic` is not provided, keep the existing retry-loop logic unchanged
    - _Requirements: 1.2, 2.1, 2.2, 2.3, 3.1, 3.2, 3.3, 4.1, 4.2, 4.3, 4.4_

  - [x] 2.3 Write property test: RegisterSchema accepts optional mnemonic correctly
    - **Property 1: RegisterSchema accepts optional mnemonic correctly**
    - Test that RegisterSchema accepts payloads without `mnemonic`, with a non-empty string `mnemonic`, and rejects payloads with an empty string `mnemonic`
    - Use `fast-check` to generate random payloads
    - **Validates: Requirements 1.1, 1.3**

  - [x] 2.4 Write property test: Mnemonic format validation against MnemonicRegex
    - **Property 2: Mnemonic format validation against MnemonicRegex**
    - Test that `UserService.newUser` accepts strings matching MnemonicRegex (12/15/18/21/24 words) and rejects non-matching strings with `TranslatableSuiteError(Validation_MnemonicRegex)`
    - **Validates: Requirements 2.1, 2.2**

  - [x] 2.5 Write property test: Whitespace trimming before validation
    - **Property 3: Whitespace trimming before validation**
    - Test that valid BIP39 mnemonics padded with arbitrary leading/trailing whitespace still pass format validation after trimming
    - **Validates: Requirements 2.3**

  - [x] 2.6 Write property test: HMAC determinism
    - **Property 4: HMAC determinism**
    - Test that `MnemonicService.getMnemonicHmac` produces identical hex strings for the same mnemonic and different hex strings for different mnemonics
    - **Validates: Requirements 3.1**

  - [x] 2.7 Write property test: Uniqueness collision detection
    - **Property 5: Uniqueness collision detection**
    - Test that registering with a mnemonic whose HMAC already exists in the collection is rejected with `TranslatableSuiteError(Validation_MnemonicInUse)`
    - **Validates: Requirements 3.2**

  - [x] 2.8 Write property test: Deterministic key derivation round-trip
    - **Property 6: Deterministic key derivation round-trip**
    - Test that `BackendMember.newMember(eciesService, ..., forceMnemonic=mnemonic)` produces the same public key as `Member.fromMnemonic(mnemonic, ...)`, and the returned mnemonic equals the input
    - **Validates: Requirements 4.1, 4.2**

  - [x] 2.9 Write property test: Registration invariants preserved with user-provided mnemonic
    - **Property 7: Registration invariants preserved with user-provided mnemonic**
    - Test that registration with a user-provided mnemonic always produces non-empty backup codes, and when a password is also provided, `passwordWrappedPrivateKey` is non-null
    - **Validates: Requirements 4.3, 4.4**

- [x] 3. Checkpoint - Backend complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Extend frontend AuthService and AuthProvider
  - [x] 4.1 Add optional `mnemonic` parameter to `AuthService.register`
    - In `packages/digitaldefiance-express-suite-react-components/src/services/authService.ts`:
      - Add `mnemonic?: string` parameter to the `register` method signature
      - Include `...(mnemonic ? { mnemonic } : {})` in the POST request body
    - _Requirements: 6.1, 6.2_
  - [x] 4.2 Add optional `mnemonic` parameter to `AuthProvider.register`
    - In `packages/digitaldefiance-express-suite-react-components/src/contexts/AuthProvider.tsx`:
      - Add `mnemonic?: string` to the `register` function in the `AuthContextData` interface
      - Update the `register` implementation in `AuthProviderInner` to accept and pass `mnemonic` through to `AuthService.register`
    - _Requirements: 6.3_

  - [x] 4.3 Write property test: Mnemonic included in POST request body
    - **Property 9: Mnemonic included in POST request body**
    - Test that when a non-empty mnemonic is passed to `AuthService.register`, the POST body contains `mnemonic` equal to that string; when omitted, the body has no `mnemonic` field
    - **Validates: Requirements 6.2**

- [x] 5. Extend RegisterForm and RegisterFormWrapper
  - [x] 5.1 Add mnemonic field to `RegisterForm`
    - In `packages/digitaldefiance-express-suite-react-components/src/components/RegisterForm.tsx`:
      - Add `mnemonic?: string` to `RegisterFormValues` interface
      - Add `mnemonic?: string` to the `labels` prop type in `RegisterFormProps`
      - Add `showMnemonicInput` boolean state, defaulting to `false`
      - Add a toggle button/link to reveal the mnemonic input (hidden by default)
      - Add a `TextField` for mnemonic input, visible only when `showMnemonicInput` is true
      - Add client-side Yup validation: when mnemonic is non-empty, validate against `Constants.MnemonicRegex`
      - Include `mnemonic` in form submission values when populated
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_
  - [x] 5.2 Pass mnemonic through `RegisterFormWrapper`
    - In `packages/digitaldefiance-express-suite-react-components/src/wrappers/RegisterFormWrapper.tsx`:
      - Update `handleSubmit` to pass `values.mnemonic` as the fifth argument to `register()`
    - _Requirements: 6.4_

  - [x] 5.3 Write property test: Client-side mnemonic Yup validation matches MnemonicRegex
    - **Property 8: Client-side mnemonic Yup validation matches MnemonicRegex**
    - Test that the Yup validation schema for the mnemonic field accepts strings matching `Constants.MnemonicRegex` and rejects non-matching strings
    - **Validates: Requirements 5.3**

  - [x] 5.4 Write unit tests for RegisterForm mnemonic UI
    - Test toggle reveals mnemonic input (hidden by default)
    - Test form submission includes mnemonic value
    - Test custom label via `labels` prop
    - _Requirements: 5.1, 5.2, 5.4, 5.5_

- [x] 6. Frontend error handling for mnemonic validation and collision errors
  - [x] 6.1 Display backend mnemonic errors on the RegisterForm
    - Ensure the `RegisterForm` and `RegisterFormWrapper` map backend error responses for mnemonic format and uniqueness failures to the mnemonic field's error state (`apiErrors.mnemonic` or `errors.mnemonic`)
    - Handle both express-validator field errors and `TranslatableSuiteError` responses
    - _Requirements: 7.1, 7.2_

  - [x] 6.2 Write unit tests for mnemonic error display
    - Test that a backend format validation error is displayed on the mnemonic field
    - Test that a backend collision error is displayed with the translated message
    - _Requirements: 7.1, 7.2_

- [x] 7. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- The design reuses the existing `forceMnemonic` parameter on `BackendMember.newMember()`, so no new cryptographic code paths are needed
