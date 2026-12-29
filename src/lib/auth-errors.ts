type AuthErrorLike = {
  code?: string;
  message?: string;
};

function codeOf(error: unknown): string {
  if (error && typeof error === "object") {
    const code = (error as AuthErrorLike).code;
    if (typeof code === "string") return code;
  }
  return "";
}

export function friendlyAuthError(error: unknown, fallback: string): string {
  const code = codeOf(error);

  switch (code) {
    case "auth/email-already-in-use":
      return "An AEVORA account already exists for this email. Sign in instead of creating a new one.";
    case "auth/invalid-email":
      return "That email address doesn't look valid.";
    case "auth/missing-email":
      return "Enter your email address first.";
    case "auth/weak-password":
      return "Choose a stronger password — at least 6 characters.";
    case "auth/wrong-password":
    case "auth/invalid-credential":
    case "auth/invalid-login-credentials":
      return "Incorrect email or password. Try again or create an account.";
    case "auth/user-not-found":
      return "No AEVORA account exists for that email. Create one instead.";
    case "auth/too-many-requests":
      return "Too many attempts — wait a moment and try again.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return "The sign-in window closed before finishing. Try again.";
    case "auth/popup-blocked":
      return "Your browser blocked the sign-in popup. Allow popups for AEVORA and try again.";
    case "auth/account-exists-with-different-credential":
      return "This email already uses a different sign-in method. Sign in with that method first.";
    case "auth/credential-already-in-use":
      return "This sign-in is already linked to another AEVORA account.";
    case "auth/network-request-failed":
      return "Network problem — check your connection and try again.";
    case "auth/operation-not-allowed":
      return "This sign-in method isn't enabled for AEVORA yet.";
    case "auth/invalid-api-key":
    case "auth/api-key-not-valid":
    case "auth/configuration-not-found":
      return "AEVORA sign-in isn't configured right now. Please try again later.";
    case "auth/unauthorized-domain":
      return "This website domain isn't authorized for AEVORA sign-in yet.";
    case "auth/missing-password":
      return "Enter your password.";
    case "auth/user-disabled":
      return "This AEVORA account has been disabled.";
    default:
      return fallback;
  }
}
