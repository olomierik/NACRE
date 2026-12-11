'use server';

import { safeParsePolicy, type PolicyRules } from '@aetherpay/core';
import {
  compilePolicy as compile,
  describePolicy,
  PolicyCompileError,
  providerFromEnv,
} from '@aetherpay/policy-compiler';
import { revalidatePath } from 'next/cache';
import { audit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { fail, str } from './state';

export interface CompileState {
  error?: string;
  text?: string;
  policy?: PolicyRules;
  summary?: string[];
  explanation?: string[];
  warnings?: string[];
  unsupported?: string[];
  compiledBy?: string;
}

/**
 * English → policy preview. Nothing is saved here: the user reviews the deterministic
 * summary and the JSON, then confirms with savePolicy.
 */
export async function compilePolicyAction(
  projectId: string,
  _prev: CompileState,
  form: FormData,
): Promise<CompileState> {
  const text = str(form, 'text');
  try {
    await requireProject(projectId, 'ADMIN');
    const provider = providerFromEnv();
    const r = await compile(text, { provider });
    return {
      text,
      policy: r.policy,
      summary: describePolicy(r.policy),
      explanation: r.explanation,
      warnings: r.warnings,
      unsupported: r.unsupported,
      compiledBy: `${r.provider}/${r.model}`,
    };
  } catch (err) {
    if (err instanceof PolicyCompileError) {
      return {
        text,
        error: `${err.message}${err.issues.length ? `: ${err.issues.slice(0, 3).join('; ')}` : ''}`,
      };
    }
    return { text, ...fail(err) };
  }
}

export interface SaveState {
  error?: string;
  ok?: string;
}

export async function savePolicy(
  projectId: string,
  _prev: SaveState,
  form: FormData,
): Promise<SaveState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const name = str(form, 'name') || 'Policy';
    const agentId = str(form, 'agentId') || null;
    const policyId = str(form, 'policyId') || null;
    const sourceText = str(form, 'sourceText') || null;
    const compiledBy = str(form, 'compiledBy') || 'manual';
    let json: unknown;
    try {
      json = JSON.parse(str(form, 'rules'));
    } catch {
      return { error: 'Rules must be valid JSON' };
    }
    // Server-side validation: the only gate between user input and enforcement.
    const parsed = safeParsePolicy(json);
    if (!parsed.success) {
      return {
        error: parsed.error.issues
          .slice(0, 4)
          .map((i) => `${i.path.join('.') || 'rules'}: ${i.message}`)
          .join('; '),
      };
    }
    if (agentId) {
      const agent = await prisma.agent.findFirst({ where: { id: agentId, projectId } });
      if (!agent) return { error: 'Agent not found' };
    }
    const data = {
      name: name.slice(0, 80),
      rules: parsed.data as object,
      sourceText: sourceText?.slice(0, 4000) ?? null,
      compiledBy: compiledBy.slice(0, 120),
    };
    const policy = policyId
      ? await prisma.policy.update({ where: { id: policyId, projectId }, data })
      : await prisma.policy.create({ data: { ...data, projectId, agentId } });
    await audit(projectId, user.id, policyId ? 'policy.updated' : 'policy.created', policy.id, {
      agentId,
      rules: parsed.data,
    });
    revalidatePath(`/projects/${projectId}`, 'layout');
    return { ok: 'Policy saved and now enforced.' };
  } catch (err) {
    return fail(err);
  }
}

export async function setPolicyEnabled(
  projectId: string,
  policyId: string,
  enabled: boolean,
): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.policy.update({ where: { id: policyId, projectId }, data: { enabled } });
  await audit(projectId, user.id, enabled ? 'policy.enabled' : 'policy.disabled', policyId);
  revalidatePath(`/projects/${projectId}`, 'layout');
}

export async function deletePolicy(projectId: string, policyId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.policy.delete({ where: { id: policyId, projectId } });
  await audit(projectId, user.id, 'policy.deleted', policyId);
  revalidatePath(`/projects/${projectId}`, 'layout');
}
