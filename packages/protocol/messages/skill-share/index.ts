import { z } from "zod";

/**
 * Phone → computer: make a Skill one every project on this computer can use. `share` copies the SKILL.md
 * folder a Mesh's repository holds (`projectId`, `name`) into the computer's own Skills; `create` writes a
 * new one from `description` and `instructions`. Only the computer's own paired phones may ask.
 */
export const SkillShare = z.object({
  type: z.literal("skill.share"),
  requestId: z.string().min(1).max(128),
  endpointId: z.string().min(1).max(160),
  action: z.enum(["share", "create"]),
  name: z.string().trim().min(1).max(160),
  projectId: z.string().min(1).max(256).optional(),
  description: z.string().trim().min(1).max(500).optional(),
  instructions: z.string().min(1).max(20_000).optional(),
  createdAt: z.number().finite(),
}).strict().refine(value => value.action === "share"
  ? value.projectId !== undefined && value.description === undefined && value.instructions === undefined
  : value.projectId === undefined && value.description !== undefined && value.instructions !== undefined,
"share names a Mesh; create carries a description and instructions");
export type SkillShare = z.infer<typeof SkillShare>;

/**
 * Computer → the asking phone. `missing`: the Mesh or its repository holds no such Skill here. `exists`: a
 * different Skill of that name is already shared. `invalid`: the name or folder cannot be used (a link, too
 * large). `unavailable`: the files could not be written. Readers show a code they do not know as a refusal.
 */
export const SkillShareResult = z.object({
  type: z.literal("skill.share.result"),
  requestId: z.string().min(1).max(128),
  endpointId: z.string().min(1).max(160),
  ok: z.boolean(),
  name: z.string().min(1).max(160),
  reason: z.string().regex(/^[a-z][a-z_-]{0,39}$/).optional(),
  checkedAt: z.number().finite(),
}).strict().refine(value => value.ok === (value.reason === undefined));
export type SkillShareResult = z.infer<typeof SkillShareResult>;
