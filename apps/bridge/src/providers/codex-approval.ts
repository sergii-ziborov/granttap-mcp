/** Keep the existing sandbox and switch only who reviews approval requests. */
export function codexApproval(mode: string | undefined, access?: string) {
  if (mode !== "auto" && mode !== "manual") return undefined;
  return {
    approvalPolicy: "on-request" as const,
    approvalsReviewer: mode === "auto" && access !== "read-only" ? "auto_review" as const : "user" as const,
  };
}

export function codexApprovalArgs(mode: string | undefined, access?: string): string[] {
  const approval = codexApproval(mode, access);
  return approval ? [
    "-c", `approval_policy="${approval.approvalPolicy}"`,
    "-c", `approvals_reviewer="${approval.approvalsReviewer}"`,
  ] : [];
}
