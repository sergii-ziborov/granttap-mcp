// This computer's GrantTap account on the card: one callout when something needs doing, and a status row.
const MANAGED_COMPUTERS = "https://granttap.com/account#managed-computers";
const PASSKEY_PAGE = /^https:\/\/granttap\.com\/connect#request=[0-9a-f-]{36}$/i;
/** The callout's button: show a QR whose scan signs in (connect makes an automatic account first when needed). */
const SHOW_QR = { label: "Show a QR", tool: "connect", args: {} };
/** While the QR on the card only pairs (GrantTap's account service gave it no grant), the sign-in page instead. */
const SIGN_IN = { label: "Sign in", tool: "sign_in", args: {} };
let accountAction = null;
/** True while a QR on the card carries no account grant: scanning it pairs but cannot sign this computer in. */
function qrOnlyPairs(state) { return state.status === "pairing" && state.qrSignsIn === false; }
/** How a computer with no working sign-in gets one, as the callout says it. */
function signInHow(state) {
  return qrOnlyPairs(state)
    ? "The QR on this card only pairs: GrantTap's account service gave it no sign-in. Sign in on granttap.com with your "
      + "GrantTap passkey or login instead."
    : "Show a QR and scan it with GrantTap on your phone: with a GrantTap app that has QR sign-in, the scan signs this "
      + "computer in, with no passkey. With an older app, sign in on granttap.com (granttap sign-in).";
}

/** `accountLink` from the server; an older server's `accountLinkSaved` alone reads as ok or none. */
function accountOf(state) {
  const link = state.accountLink;
  if (link && typeof link.state === "string") return link;
  return { state: state.accountLinkSaved === true ? "ok" : "none", reason: "", checkedAt: null, answeredBy: null, automatic: false };
}
function signedIn(account) { return account.state !== "none" && account.state !== "revoked"; }
function notCovered(account) { return account.state === "seat_limit" || account.state === "no_subscription"; }
/** Signed in to an account GrantTap made for this computer, with no passkey and no login yet. */
function automatic(account) { return signedIn(account) && account.automatic === true; }
/** GrantTap's own relay asks for an account, which the pairing QR's scan gives; a computer's own relay does not ask. */
function grantTapRelay(state) { return !state.relay || state.relay === "relay.granttap.com"; }

/** Why phones cannot reach this paired computer, when the account is the reason; empty when it is not. */
function accountBlockedText(state) {
  const account = accountOf(state);
  if (state.status === "disconnected" || !grantTapRelay(state)) return "";
  if (account.state === "revoked") return "Signed out of GrantTap · phones cannot reach this computer";
  if (account.state === "none" && state.accountLink) return "Not signed in to GrantTap · phones cannot reach this computer";
  if (notCovered(account)) return "Not covered by your subscription · phones cannot reach this computer";
  return "";
}

function coverageText(account) {
  return account.state === "seat_limit"
    ? "Every computer place on your plan is in use. Turn another computer off under Managed computers, or choose a larger plan in GrantTap → Subscription."
    : "Subscribe in GrantTap → Subscription on your iPhone, or turn this computer on under Managed computers if your plan has room.";
}

/**
 * The callout, or null: { title, detail, action (the button: label, tool, args) or null, managed (show the
 * Managed computers link), neutral (information, not an alarm) }. Not paired yet, the pairing panel's QR is the
 * next step whatever the account says, so a missing sign-in has no callout of its own.
 */
function accountAlert(state, account) {
  const reason = account.reason ? ` (${account.reason.replace(/\.$/, "")})` : "";
  const blocking = state.status !== "disconnected" && grantTapRelay(state);
  const signInAction = qrOnlyPairs(state) ? SIGN_IN : SHOW_QR;
  if (account.state === "revoked" && blocking) {
    return { title: "Signed out of GrantTap", detail: `GrantTap no longer accepts this computer's sign-in${reason}. Phones `
      + `cannot reach it through GrantTap's relay until it signs in again. ${signInHow(state)}`, action: signInAction };
  }
  if (account.state === "none" && blocking) {
    return { title: "This computer is not signed in", detail: "Phones cannot reach it through GrantTap's relay until it is "
      + `signed in. ${signInHow(state)}`, action: signInAction };
  }
  if (account.state === "no_subscription" && automatic(account)) {
    return { title: "This computer's automatic account has no subscription", neutral: true, detail: "Show a QR and scan it "
      + "with GrantTap on a phone signed in to your subscribed account: with a GrantTap app that has QR sign-in, the scan "
      + "moves this computer there. Or sign in to that account with Add a passkey or login, or subscribe in GrantTap → "
      + "Subscription on the phone in this account.",
    action: state.status === "disconnected" ? SHOW_QR
      : { label: "Show a QR", tool: "reconnect", args: { confirmed: true, mode: "reconnect" } } };
  }
  if (notCovered(account)) {
    return { title: "This computer is not covered by your subscription", managed: true, neutral: true,
      detail: `${coverageText(account)}${account.reason ? ` GrantTap says: ${account.reason}` : ""}` };
  }
  if (account.state === "unreachable") {
    const since = typeof account.checkedAt === "number" ? ` Last tried ${relativeAge(Date.now() - account.checkedAt)}.` : "";
    return { title: "GrantTap's account service is not answering", detail: `This computer keeps trying.${since} If it lasts, sign in again.`,
      action: { label: "Sign in again", tool: "sign_in", args: {} } };
  }
  return null;
}

/** The status row under This computer: what the sign-in is, in a few words. */
function accountStatusText(state, account) {
  const auto = automatic(account);
  if (account.state === "ok") {
    if (typeof account.checkedAt !== "number") return auto ? "Signed in automatically; checking with GrantTap…" : "Signed in; checking with GrantTap…";
    return auto ? "Signed in automatically · no passkey or login yet."
      : "Signed in. Phones signed in to the same account link this computer without a QR.";
  }
  if (account.state === "none") {
    if (!grantTapRelay(state)) return "Not signed in · this computer's own relay needs no account.";
    return state.status === "disconnected" ? "Not signed in · scanning the pairing QR signs this computer in." : "Not signed in.";
  }
  if (account.state === "no_subscription" && auto) return "Signed in automatically · not covered by a subscription.";
  return { revoked: "Signed out by GrantTap.", seat_limit: "Signed in · not covered: the plan's computers are all in use.",
    no_subscription: "Signed in · not covered by a subscription.", unreachable: "Signed in · the account service is not answering." }[account.state]
    || "Unknown.";
}

function renderAccount(state, meta) {
  const account = accountOf(state);
  const candidate = state.passkeyUrl || meta.passkeyUrl;
  const passkeyUrl = typeof candidate === "string" && PASSKEY_PAGE.test(candidate) ? candidate : "";
  const found = accountAlert(state, account);
  // With no callout of its own, the optional page (sign_in) is about adding a passkey or login.
  const alert = found ?? { title: "Add a passkey or login", detail: "" };
  accountAction = passkeyUrl ? null : alert.action ?? null;
  // A plan to change is information, not an alarm; a sign-in to do is.
  $("account-alert").classList.toggle("neutral", Boolean(alert.neutral) && !passkeyUrl);
  show("account-alert", Boolean(found) || Boolean(passkeyUrl));
  $("account-alert-title").textContent = alert.title;
  $("account-alert-detail").textContent = !passkeyUrl ? alert.detail : signedIn(account)
    ? "Open granttap.com to give this computer's automatic GrantTap account its first passkey or login, or to sign it "
      + "in to an account you already have (its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone). The page is valid for 15 minutes; "
      + "the passkey or password is entered only there."
    : "Open granttap.com to sign this computer in with your GrantTap passkey or login. The page is valid for 15 "
      + "minutes; the passkey or password is entered only there.";
  $("account-action").textContent = accountAction?.label || "Show a QR";
  show("account-action", Boolean(accountAction));
  show("managed-computers", Boolean(alert.managed));
  $("managed-computers").setAttribute("href", MANAGED_COMPUTERS);
  show("passkey-link", Boolean(passkeyUrl));
  if (passkeyUrl) $("passkey-link").setAttribute("href", passkeyUrl);
  else $("passkey-link").removeAttribute("href");
  $("account-status").textContent = accountStatusText(state, account);
  show("add-passkey", automatic(account) && !passkeyUrl);
}
