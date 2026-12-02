// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { readFileSync, lstatSync } from 'node:fs';
import * as z from 'zod/v4';

export const groups = ['emmake','fliparas','iaempleado','kairoseth'] as const;
export type Group = typeof groups[number];
export const dedicatedGroups = ['fliparas','iaempleado','kairoseth'] as const;
export type DedicatedGroup = typeof dedicatedGroups[number];
export const routing = Object.freeze({
  emmake:'emmake', escenora:'emmake', gslhub:'emmake', eduardoyauriluna:'emmake',
  fliparas:'fliparas', iaempleado:'iaempleado', kairoseth:'kairoseth'
} as const);
export type Brand = keyof typeof routing;
export function resolveBrand(brand: string): Group {
  if (!Object.hasOwn(routing, brand)) throw new Error('Unapproved brand');
  return routing[brand as Brand];
}
const hostname = z.string().regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/);
const mailboxSchema = z.strictObject({
  address: z.email(),
  passwordEnv: z.string().regex(/^MAIL_MANAGER_[A-Z0-9_]+_PASSWORD$/),
  imapHost: hostname, imapPort: z.literal(993),
  smtpHost: hostname, smtpPort: z.union([z.literal(465),z.literal(587)])
});
const configSchema = z.strictObject({mailboxes:z.partialRecord(z.enum(dedicatedGroups), mailboxSchema)});
export type Config = z.infer<typeof configSchema>;
export type Mailbox = z.infer<typeof mailboxSchema>;
export function parseConfig(raw: unknown): Config {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Invalid mailbox configuration');
  const accounts = Object.values(parsed.data.mailboxes);
  if (new Set(accounts.map(x=>x.address.toLowerCase())).size !== accounts.length ||
      new Set(accounts.map(x=>x.passwordEnv)).size !== accounts.length)
    throw new Error('Duplicate mailbox address or secret reference');
  return parsed.data;
}
export function loadConfig(path: string | undefined): Config {
  if (!path) return {mailboxes:{}};
  try {
    const stat=lstatSync(path);
    if (!stat.isFile() || (stat.mode & 0o077)!==0 ||
        (process.getuid && stat.uid !== process.getuid())) throw new Error('Unsafe file');
    return parseConfig(JSON.parse(readFileSync(path,'utf8')));
  } catch { throw new Error('Cannot load private mailbox configuration'); }
}
export function selectMailbox(config: Config, brand: string, env: NodeJS.ProcessEnv=process.env) {
  const group=resolveBrand(brand);
  if (group === 'emmake') throw new Error('Use external Gmail connection for Emmake');
  const mailbox=config.mailboxes[group];
  if (!mailbox) throw new Error('Mailbox not configured');
  const password=env[mailbox.passwordEnv];
  if (!password) throw new Error('Mailbox credentials unavailable');
  return {group,mailbox,password};
}
export function listGroups(config: Config, env: NodeJS.ProcessEnv=process.env) {
  return groups.map(group=>{
    const mailbox=group==='emmake' ? undefined : config.mailboxes[group];
    return {group,transport:group==='emmake' ? 'external-gmail' : 'imap-smtp',
      configured:!!mailbox,credentialAvailable:!!(mailbox && env[mailbox.passwordEnv]),
      status:group==='emmake' ? 'external-connection-not-checked-here' :
        mailbox && env[mailbox.passwordEnv] ? 'ready-for-probe' : 'not-configured',
      brands:Object.keys(routing).filter(b=>resolveBrand(b)===group)};
  });
}
