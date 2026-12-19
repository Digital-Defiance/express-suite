# Requirements Document

## Introduction

This feature extends the user registration flow to accept an optional user-provided BIP39 mnemonic phrase. Currently, the system always generates a new mnemonic during registration via `BackendMember.newMember()` and retries until a unique one is found. This change allows clients to supply their own mnemonic (e.g., generated client-side), which the backend validates, checks for uniqueness against the existing mnemonic collection, and uses in place of a server-generated one. The frontend `RegisterForm` and supporting services are also extended to support this flow.

## Glossary

- **Registration_Service**: The backend `UserService.newUser` method and `UserController.register` endpoint responsible for creating new user accounts.
- **Mnemonic_Service**: The `MnemonicService` class that manages HMAC-based mnemonic uniqueness checking and storage.
- **RegisterSchema**: The Zod validation schema used by the registration endpoint to validate incoming request bodies.
- **Register_Form**: The React `RegisterForm` component in `digitaldefiance-express-suite-react-components` that renders the registration UI.
- **Auth_Service**: The frontend `AuthService` class that makes API calls to the backend registration endpoint.
- **Auth_Provider**: The React `AuthProvider` context that exposes the `register` function to the component tree.
- **Mnemonic**: A BIP39-compliant phrase of 12, 15, 18, 21, or 24 words used for cryptographic identity recovery.
- **HMAC**: A keyed hash used to check mnemonic uniqueness without storing the plaintext mnemonic.
- **MnemonicRegex**: The regular expression defined in constants that validates BIP39 mnemonic format (12/15/18/21/24 words).

## Requirements

### Requirement 1: Accept Optional Mnemonic in Registration Request

**User Story:** As a client application developer, I want to provide a pre-generated mnemonic during user registration, so that the user's cryptographic identity can be derived from a client-controlled mnemonic.

#### Acceptance Criteria

1. WHEN a registration request includes a `mnemonic` field, THE RegisterSchema SHALL accept the request with the mnemonic as an optional string parameter.
2. WHEN a registration request does not include a `mnemonic` field, THE Registration_Service SHALL generate a new mnemonic server-side using the existing `BackendMember.newMember` flow.
3. THE RegisterSchema SHALL validate that the optional `mnemonic` field, when present, is a non-empty string.

### Requirement 2: Validate User-Provided Mnemonic Format

**User Story:** As a system operator, I want user-provided mnemonics to be validated against the BIP39 format, so that only well-formed mnemonics are accepted.

#### Acceptance Criteria

1. WHEN a user-provided mnemonic is received, THE Registration_Service SHALL validate the mnemonic against the MnemonicRegex pattern (12, 15, 18, 21, or 24 words).
2. IF a user-provided mnemonic does not match the MnemonicRegex, THEN THE Registration_Service SHALL reject the request with a descriptive validation error indicating invalid mnemonic format.
3. THE Registration_Service SHALL trim whitespace from the user-provided mnemonic before validation.

### Requirement 3: Check Mnemonic Uniqueness

**User Story:** As a system operator, I want user-provided mnemonics to be checked for uniqueness, so that no two users share the same mnemonic identity.

#### Acceptance Criteria

1. WHEN a user-provided mnemonic passes format validation, THE Mnemonic_Service SHALL compute the HMAC of the mnemonic and check for an existing match in the mnemonic collection.
2. IF the HMAC of the user-provided mnemonic already exists in the mnemonic collection, THEN THE Registration_Service SHALL reject the request with an error indicating the mnemonic is already in use.
3. WHEN the user-provided mnemonic is unique, THE Mnemonic_Service SHALL store the HMAC of the mnemonic in the mnemonic collection within the same transaction as user creation.

### Requirement 4: Create User with User-Provided Mnemonic

**User Story:** As a client application developer, I want the system to derive the user's cryptographic identity from the provided mnemonic, so that the user's keys are deterministically linked to the mnemonic they control.

#### Acceptance Criteria

1. WHEN a valid, unique user-provided mnemonic is supplied, THE Registration_Service SHALL use the mnemonic to create a `BackendMember` instead of generating a new random one.
2. THE Registration_Service SHALL return the user-provided mnemonic in the registration response, consistent with the existing response format.
3. WHEN a password is also provided alongside a user-provided mnemonic, THE Registration_Service SHALL wrap the derived private key with the password, consistent with the existing password-based key wrapping flow.
4. THE Registration_Service SHALL generate and encrypt backup codes for the new user regardless of whether the mnemonic was user-provided or server-generated.

### Requirement 5: Extend Frontend Registration Form

**User Story:** As a user, I want the option to provide my own mnemonic during registration, so that I can use a mnemonic I generated and securely stored myself.

#### Acceptance Criteria

1. THE Register_Form SHALL include an optional text input field for entering a user-provided mnemonic.
2. THE Register_Form SHALL provide a toggle or mechanism to reveal the mnemonic input field, keeping it hidden by default to avoid confusing users who do not need this feature.
3. WHEN the mnemonic input field is visible and populated, THE Register_Form SHALL validate the mnemonic client-side against the MnemonicRegex pattern before submission.
4. WHEN a user-provided mnemonic is present, THE Register_Form SHALL include the mnemonic in the form submission values.
5. THE Register_Form SHALL support a customizable label for the mnemonic input field via the existing `labels` prop.

### Requirement 6: Extend Frontend Auth Service and Provider

**User Story:** As a frontend developer, I want the `AuthService` and `AuthProvider` to support passing a mnemonic during registration, so that the full registration flow works end-to-end.

#### Acceptance Criteria

1. THE Auth_Service `register` method SHALL accept an optional `mnemonic` string parameter.
2. WHEN a mnemonic is provided, THE Auth_Service SHALL include the `mnemonic` field in the POST request body to `/user/register`.
3. THE Auth_Provider `register` function SHALL accept an optional `mnemonic` string parameter and pass it through to the Auth_Service.
4. THE Register_Form wrapper (`RegisterFormWrapper`) SHALL pass the user-provided mnemonic from the form values to the Auth_Provider `register` function.

### Requirement 7: Error Handling for User-Provided Mnemonic

**User Story:** As a user, I want clear error messages when my provided mnemonic is rejected, so that I can understand what went wrong and correct the issue.

#### Acceptance Criteria

1. IF the backend rejects a user-provided mnemonic due to format validation failure, THEN THE Register_Form SHALL display the validation error associated with the mnemonic input field.
2. IF the backend rejects a user-provided mnemonic due to a uniqueness collision, THEN THE Register_Form SHALL display an error indicating the mnemonic is already in use.
3. WHEN a mnemonic collision error is returned, THE Registration_Service SHALL use a translatable error string key so the error message supports internationalization.
