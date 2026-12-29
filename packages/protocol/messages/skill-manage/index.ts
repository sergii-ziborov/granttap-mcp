import { z } from "zod";

/** The longest SKILL.md that is read or written from the phone, in UTF-16 units. */
export const SKILL_TEXT_MAX = 60_000;
const Digest = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * Phone → computer: manage one Skill this computer has. `off` hides it from its agents and refuses it in
 * every chat, `on` brings it back, `remove` takes a personal Skill out of every agent's folder, `read`
 * answers its SKILL.md, and `edit` replaces that text when it is still the one `read` gave (`digest`).
 * Only the computer's own paired phones may ask.
 */
export const SkillManage = z.object({
  type: z.literal("skill.manage"),
  requestId: z.string().min(1).max(128),
  endpointId: z.string().min(1).max(160),
  action: z.enum(["off", "on", "remove", "read", "edit"]),
  name: z.string().trim().min(1).max(160),
  text: z.string().min(1).max(SKILL_TEXT_MAX).optional(),
  digest: Digest.optional(),
  createdAt: z.number().finite(),
}).strict().refine(value => (value.action === "edit") === (value.text !== undefined && value.digest !== undefined)
  && (value.action === "edit" || value.text === undefined && value.digest === undefined),
"only edit carries a text and the digest it replaces");
export type SkillManage = z.infer<typeof SkillManage>;

/**
 * Computer → the asking phone. `missing`: no such Skill here now. `managed`: a plugin, claude.ai or a
 * repository keeps it, so it can only be turned off. `changed`: its text is no longer the one that was read.
 * `invalid`: the text lost its name or description. `large`: too long for the phone. `unavailable`: the files
 * could not be changed. Readers show a code they do not know as a refusal.
 */
export const SkillManageResult = z.object({
  type: z.literal("skill.manage.result"),
  requestId: z.string().min(1).max(128),
  endpointId: z.string().min(1).max(160),
  action: z.enum(["off", "on", "remove", "read", "edit"]),
  ok: z.boolean(),
  name: z.string().min(1).max(160),
  reason: z.string().regex(/^[a-z][a-z_-]{0,39}$/).optional(),
  text: z.string().max(SKILL_TEXT_MAX).optional(),
  digest: Digest.optional(),
  checkedAt: z.number().finite(),
}).strict().refine(value => value.ok === (value.reason === undefined));
export type SkillManageResult = z.infer<typeof SkillManageResult>;
