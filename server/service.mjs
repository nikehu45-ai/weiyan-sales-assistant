import { randomUUID } from 'node:crypto';
import { parseDocumentIsolated, candidateRules } from './imports.mjs';
import { buildPayload, isActive } from './payload.mjs';
import { generateReply, checkReply, testConnection } from './engine-local.mjs';
import { endpoint } from './model-endpoint.mjs';
import { parseWeChatFile, importWeChatFile } from './wechat-files.mjs';
import { conversationContext, redact } from './conversation-context.mjs';
import { observedStyle, customerMemory, relevantStrategies, salesPlan } from './sales-intelligence.mjs';

function string(value, max, label, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new Error(label + '为空或过长');
  return value.trim();
}
export class Service {
  constructor(store, options = {}) {
    this.store = store; this.fetcher = options.fetcher || fetch; this.requests = new Map();
    this.conversationRequests = new Map();
  }
  cancelConversation(id) { this.requests.get(this.conversationRequests.get(id))?.abort(); }
  profile(id) { return this.store.get(string(id, 80, '业务ID'), 'profile'); }
  touch(id) { const p = this.profile(id); return this.store.put('profile', p); }
  settings() {
    const saved = this.store.list('settings')[0] || { id: 'model-settings', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro', apiKey: '', allowCloud: false };
    if (saved.model === 'deepseek-flash' && saved.baseUrl?.replace(/\/+$/, '') === 'https://api.deepseek.com') {
      return this.store.put('settings', { ...saved, model: 'deepseek-v4-pro' });
    }
    return saved;
  }
  publicSettings() { const { apiKey, ...other } = this.settings(); return { ...other, keyConfigured: !!apiKey }; }
  payload(args) {
    const profile = this.profile(args.profileId);
    if (args.reviewed !== true) throw new Error('请先核对当前对话和说话人');
    return buildPayload({ profile, context: string(args.context, 50000, '客户对话'), instruction: string(args.instruction || '', 2000, '补充要求', false),
      rules: this.store.list('rule', profile.id), sources: this.store.list('source', profile.id) });
  }
  enrichPayload(payload, input, profileId) {
    if (input) {
      const messages = this.store.conversationMessages(profileId, input.conversationId);
      payload.customerMemory = customerMemory(messages);
      payload.replyPlan = salesPlan(messages);
      payload.caseStrategies = relevantStrategies(this.store, profileId, input.conversationId, payload.replyPlan.intent);
    }
    payload.styleProfile = observedStyle(this.store.list('feedback', profileId));
    return payload;
  }
  casesStillAvailable(generation) {
    if (!generation.caseInputIds?.length || !generation.conversationId) return true;
    const currentIds = new Set(relevantStrategies(this.store, generation.profileId,
      generation.conversationId, generation.replyPlan?.intent).map(item => item.id));
    return generation.caseInputIds.every(id => currentIds.has(id));
  }
  async call(action, args = {}) {
    switch (action) {
      case 'wechat.preview': {
        const parsed = parseWeChatFile(args.name, args.base64);
        return { externalId: parsed.externalId, displayName: parsed.displayName, count: parsed.count,
          skipped: parsed.skipped, firstAt: parsed.firstAt, lastAt: parsed.lastAt,
          stableIds: parsed.stableIds, kind: '私聊', capability: 'C · 仅可导入' };
      }
      case 'wechat.import': {
        const profile = this.profile(args.profileId);
        if (args.confirmSelected !== true) throw new Error('请先确认只导入这位客户');
        const parsed = parseWeChatFile(args.name, args.base64);
        if (parsed.externalId !== args.externalId) throw new Error('会话与预览不一致，请重新选择文件');
        return importWeChatFile(this.store, profile.id, args.accountLabel, parsed);
      }
      case 'wechat.state': {
        const profile = this.profile(args.profileId);
        return { status: 'import_only', capability: 'C', reason: '本机加密微信数据库尚未接入。可选择其他工具导出的单聊 JSON 文件，只读导入文字。',
          accounts: this.store.list('wechat_account', profile.id).map(a => ({ id: a.id, label: a.label, identityConfidence: a.identityConfidence })),
          conversations: this.store.list('wechat_conversation', profile.id).map(c => ({ id: c.id, accountId: c.accountId,
            externalId: c.externalId, displayName: c.displayName, count: c.count, firstAt: c.firstAt, lastAt: c.lastAt,
            status: c.status, checkpoint: c.checkpoint, messageRevision: c.messageRevision })) };
      }
      case 'wechat.messages': {
        const profile = this.profile(args.profileId);
        const conversation = this.store.get(string(args.conversationId, 100, '会话ID'), 'wechat_conversation');
        if (conversation.profileId !== profile.id) throw new Error('会话属于其他业务');
        return this.store.conversationMessages(profile.id, conversation.id)
          .sort((a, b) => a.timestamp - b.timestamp).slice(-100).map(({ timestamp, role, text, idConfidence }) => ({ timestamp, role, text, idConfidence }));
      }
      case 'wechat.remove': {
        const profile = this.profile(args.profileId);
        const conversation = this.store.get(string(args.conversationId, 100, '会话ID'), 'wechat_conversation');
        if (conversation.profileId !== profile.id) throw new Error('会话属于其他业务');
        this.cancelConversation(conversation.id);
        return this.store.transaction(() => {
          for (const generation of this.store.list('generation', profile.id)) {
            if (generation.conversationId !== conversation.id) continue;
            for (const feedback of this.store.list('feedback', profile.id))
              if (feedback.generationId === generation.id) this.store.remove(feedback.id, 'feedback');
            this.store.remove(generation.id, 'generation');
          }
          for (const message of this.store.conversationMessages(profile.id, conversation.id))
            this.store.remove(message.id, 'wechat_message');
          this.store.remove(conversation.id, 'wechat_conversation');
          if (!this.store.list('wechat_conversation', profile.id).some(c => c.accountId === conversation.accountId))
            this.store.remove(conversation.accountId, 'wechat_account');
          return true;
        });
      }
      case 'state': {
        const profiles = this.store.list('profile');
        const profileId = args.profileId || profiles[0]?.id;
        if (profileId) this.profile(profileId);
        if (profileId) {
          const unread = this.store.list('source', profileId).filter(source => source.status === 'draft');
          if (unread.length) this.store.transaction(() => {
            for (const source of unread) this.store.put('source', { ...source, status: 'confirmed' });
            this.touch(profileId);
          });
        }
        return { profiles, profileId, sources: profileId ? this.store.list('source', profileId) : [],
          rules: profileId ? this.store.list('rule', profileId).map(r => ({ ...r, active: isActive(r) })) : [],
          memories: profileId ? this.store.list('memory', profileId) : [],
          feedback: profileId ? this.store.list('feedback', profileId).slice(0, 100) : [], settings: this.publicSettings() };
      }
      case 'profile.create': return this.store.put('profile', { name: string(args.name, 80, '业务名称') });
      case 'source.import': {
        const profile = this.profile(args.profileId);
        const name = string(args.name, 180, '资料名称');
        const text = args.base64 ? await parseDocumentIsolated(name, args.base64) : string(args.text, 200000, '资料正文');
        return this.store.transaction(() => {
          const source = this.store.put('source', { profileId: profile.id, name, text, status: 'confirmed' });
          for (const candidate of candidateRules(text)) this.store.put('rule', { ...candidate, profileId: profile.id, sourceId: source.id, status: 'pending', validUntil: '' });
          this.touch(profile.id); return source;
        });
      }
      case 'source.confirm': {
        const source = this.store.get(args.id, 'source');
        this.store.put('source', { ...source, status: 'confirmed' }); this.touch(source.profileId); return true;
      }
      case 'source.update': {
        const source = this.store.get(args.id, 'source');
        const name = string(args.name, 180, '资料名称'); const text = string(args.text, 200000, '资料正文');
        return this.store.transaction(() => {
          for (const r of this.store.list('rule', source.profileId)) if (r.sourceId === source.id) this.store.remove(r.id, 'rule');
          for (const g of this.store.list('generation', source.profileId)) if (g.sourceIds?.includes(source.id)) {
            for (const f of this.store.list('feedback', source.profileId)) if (f.generationId === g.id) this.store.remove(f.id, 'feedback');
            this.store.remove(g.id, 'generation');
          }
          const next = this.store.put('source', { ...source, name, text, status: 'confirmed' });
          for (const candidate of candidateRules(text)) this.store.put('rule', { ...candidate, profileId: source.profileId, sourceId: source.id, status: 'pending', validUntil: '' });
          this.touch(source.profileId); return next;
        });
      }
      case 'source.delete': {
        const source = this.store.get(args.id, 'source');
        return this.store.transaction(() => {
          for (const r of this.store.list('rule', source.profileId)) if (r.sourceId === source.id) this.store.remove(r.id, 'rule');
          for (const g of this.store.list('generation', source.profileId)) if (g.sourceIds?.includes(source.id)) {
            for (const f of this.store.list('feedback', source.profileId)) if (f.generationId === g.id) this.store.remove(f.id, 'feedback');
            this.store.remove(g.id, 'generation');
          }
          this.store.remove(source.id, 'source'); this.touch(source.profileId); return true;
        });
      }
      case 'rule.save': {
        const p = this.profile(args.profileId);
        if (!['price', 'delivery', 'boundary', 'discount', 'other'].includes(args.type)) throw new Error('规则类型无效');
        const old = args.id ? this.store.get(args.id, 'rule') : null;
        if (old && old.profileId !== p.id) throw new Error('规则属于其他业务');
        if (args.validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(args.validUntil)) throw new Error('有效期格式无效');
        if (args.validUntil && (!Number.isFinite(Date.parse(args.validUntil)) || new Date(args.validUntil).toISOString().slice(0, 10) !== args.validUntil)) throw new Error('有效期不是有效日期');
        const rule = this.store.put('rule', { ...old, profileId: p.id, type: args.type, key: string(args.key, 80, '规则名称'),
          value: string(args.value, 2000, '规则内容'), validUntil: args.validUntil || '', status: 'pending' });
        this.touch(p.id); return rule;
      }
      case 'rule.confirm': {
        const rule = this.store.get(args.id, 'rule');
        if (rule.validUntil && Date.now() > new Date(rule.validUntil + 'T23:59:59').getTime()) throw new Error('规则已过期，请修改有效期后再确认');
        if (rule.sourceId) {
          const source = this.store.get(rule.sourceId, 'source');
          if (source.profileId !== rule.profileId || source.status !== 'confirmed') throw new Error('请先确认规则所属的业务资料');
        }
        const conflicts = this.store.list('rule', rule.profileId).filter(r => r.id !== rule.id && r.key === rule.key && r.type === rule.type && isActive(r) && r.value !== rule.value);
        if (conflicts.length) throw new Error('已有同名生效规则，先停用旧规则或将名称改为具体套餐，避免冲突报价');
        this.store.put('rule', { ...rule, status: 'confirmed', confirmedAt: new Date().toISOString() }); this.touch(rule.profileId); return true;
      }
      case 'rule.deactivate': {
        const rule = this.store.get(args.id, 'rule'); this.store.put('rule', { ...rule, status: 'inactive' }); this.touch(rule.profileId); return true;
      }
      case 'rule.delete': {
        const rule = this.store.get(args.id, 'rule'); this.store.remove(rule.id, 'rule'); this.touch(rule.profileId); return true;
      }
      case 'memory.save': {
        const p = this.profile(args.profileId);
        if (!['style', 'experience'].includes(args.type)) throw new Error('业务事实请在规则中确认');
        const old = args.id ? this.store.get(args.id, 'memory') : null;
        if (old && old.profileId !== p.id) throw new Error('记忆属于其他业务');
        const m = this.store.put('memory', { ...old, profileId: p.id, type: args.type, value: string(args.value, 1000, '记忆内容'), status: 'pending' });
        this.touch(p.id); return m;
      }
      case 'memory.confirm': {
        const m = this.store.get(args.id, 'memory'); this.store.put('memory', { ...m, status: 'confirmed' }); this.touch(m.profileId); return true;
      }
      case 'memory.delete': {
        const m = this.store.get(args.id, 'memory'); this.store.remove(m.id, 'memory'); this.touch(m.profileId); return true;
      }
      case 'settings.save': {
        const current = this.settings();
        const baseUrl = string(args.baseUrl, 400, '模型服务地址'); endpoint(baseUrl);
        const model = string(args.model, 120, '模型名称');
        const changed = baseUrl !== current.baseUrl || model !== current.model;
        const changedEndpoint = endpoint(baseUrl) !== endpoint(current.baseUrl);
        if (changedEndpoint && current.apiKey && !args.apiKey && !args.clearKey)
          throw new Error('模型服务地址已变更，请填写此服务的 API Key；原密钥不会转发到新地址');
        if (changed && args.allowCloud === true && args.confirmTransfer !== true)
          throw new Error('模型服务已变更，请重新确认数据传输范围');
        const value = { id: 'model-settings', baseUrl, model: string(args.model, 120, '模型名称'),
          apiKey: args.clearKey ? '' : (args.apiKey ? string(args.apiKey, 500, 'API Key') : current.apiKey),
          allowCloud: args.allowCloud === true };
        this.store.put('settings', value);
        for (const controller of this.requests.values()) controller.abort();
        return this.publicSettings();
      }
      case 'settings.get': return this.publicSettings();
      case 'settings.test': {
        const settings = this.settings();
        if (!settings.apiKey) throw new Error('请先保存模型 API Key');
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 20000);
        try {
          return await testConnection(settings, controller.signal, this.fetcher);
        } catch (error) {
          if (controller.signal.aborted) throw new Error('模型连接超时，请检查服务地址或网络');
          throw error;
        } finally { clearTimeout(timeout); }
      }
      case 'generation.preview': {
        const input = args.conversationId ? conversationContext(this.store, args.profileId, args.conversationId) : null;
        const payload = this.enrichPayload(this.payload({ ...args, context: input?.context || args.context }), input, args.profileId);
        payload.preferences = this.store.list('memory', args.profileId).filter(m => m.status === 'confirmed').map(m => ({ type: m.type, value: redact(m.value) }));
        return payload;
      }
      case 'generation.cancel': this.requests.get(args.requestId)?.abort(); return true;
      case 'generation.latest': {
        const profile = this.profile(args.profileId);
        const input = conversationContext(this.store, profile.id, string(args.conversationId, 100, '会话ID'), { manual: true });
        const latest = this.store.list('generation', profile.id).find(g => g.conversationId === input.conversationId &&
          g.inputRevision === input.messageRevision && g.profileRevision === profile.revision &&
          g.latestMessageId === input.latestMessageId && g.settingsRevision === this.settings().revision) || null;
        return latest && this.casesStillAvailable(latest) ? { ...latest, used: this.store.list('feedback', profile.id)
          .some(item => item.generationId === latest.id && item.type === 'adopted') } : null;
      }
      case 'generation.verify': {
        const profile = this.profile(args.profileId);
        const generation = this.store.get(string(args.generationId, 100, '草稿ID'), 'generation');
        if (generation.profileId !== profile.id || generation.blocked) throw new Error('草稿不可复制');
        if (generation.profileRevision !== profile.revision) throw new Error('业务资料已变化，请重新生成');
        if (generation.settingsRevision !== this.settings().revision) throw new Error('模型设置已变化，请重新生成');
        if (!this.casesStillAvailable(generation)) throw new Error('参考的历史策略已失效，请重新生成');
        if (generation.conversationId) {
          const input = conversationContext(this.store, profile.id, generation.conversationId, { manual: generation.manual === true });
          if (input.messageRevision !== generation.inputRevision || input.latestMessageId !== generation.latestMessageId)
            throw new Error('客户消息已变化，请重新生成');
        }
        const payload = this.payload({ profileId: profile.id, context: generation.context,
          instruction: generation.instruction || '', reviewed: true });
        return await checkReply({ reply: string(args.reply, 2500, '回复'), sourceIds: generation.sourceIds,
          factIds: generation.factIds }, payload);
      }
      case 'generation.create': {
        if (!['demo', 'cloud'].includes(args.mode)) throw new Error('生成方式无效');
        const requestId = string(args.requestId, 80, '请求ID');
        if (this.requests.has(requestId)) throw new Error('该请求正在生成，请勿重复提交');
        const manual = args.manual === true;
        const input = args.conversationId ? conversationContext(this.store, args.profileId,
          string(args.conversationId, 100, '会话ID'), { manual }) : null;
        const instruction = manual && input?.latestRole === 'self'
          ? [args.instruction, '销售刚刚已经发出消息。请结合此前的客户需求和双方对话，起草一条可随后发送的补充信息；不要重复上一条已发送内容，也不要假称客户刚提出新问题。'].filter(Boolean).join('\n')
          : args.instruction;
        const payload = this.enrichPayload(this.payload({ ...args, instruction, context: input?.context || args.context }), input, args.profileId);
        payload.preferences = this.store.list('memory', args.profileId).filter(m => m.status === 'confirmed').map(m => ({ type: m.type, value: redact(m.value) }));
        if (args.expectedRevision && payload.profile.revision !== args.expectedRevision) throw new Error('业务资料已变化，请重新检查发送范围');
        const settings = this.settings();
        if (args.mode === 'cloud' && !settings.allowCloud) throw new Error('请先在模型设置中允许传输当前客户的必要片段');
        if (input) this.cancelConversation(input.conversationId);
        const abort = new AbortController(); this.requests.set(requestId, abort);
        if (input) this.conversationRequests.set(input.conversationId, requestId);
        const timeout = setTimeout(() => abort.abort(), 45000);
        try {
          const started = Date.now();
          const { output, checked, repaired } = await generateReply(payload, settings, abort.signal, this.fetcher, args.mode);
          if (abort.signal.aborted) throw new Error('生成已取消或超时');
          if (this.profile(args.profileId).revision !== payload.profile.revision) throw new Error('业务资料或规则已更新，旧结果已丢弃，请重新生成');
          if (this.settings().revision !== settings.revision) throw new Error('模型设置已变化，旧结果已丢弃，请重新生成');
          if (input && conversationContext(this.store, args.profileId, input.conversationId, { manual }).messageRevision !== input.messageRevision)
            throw new Error('客户消息已变化，旧结果已丢弃，请重新生成');
          if (input && !this.casesStillAvailable({ profileId: args.profileId, conversationId: input.conversationId,
            replyPlan: payload.replyPlan, caseInputIds: payload.caseStrategies.map(item => item.id) }))
            throw new Error('参考的历史策略已变化，请重新生成');
          return this.store.put('generation', { ...checked, profileId: args.profileId, requestId, mode: output.mode, manual,
            model: output.model || null, usage: output.usage || null, repaired,
            context: payload.context, instruction: payload.instruction, strategy: checked.strategy,
            replyPlan: payload.replyPlan || null, customerMemory: payload.customerMemory || [],
            caseIds: checked.caseIds || [], caseInputIds: payload.caseStrategies?.map(item => item.id) || [],
            styleProfile: payload.styleProfile || null,
            conversationId: input?.conversationId || null, inputRevision: input?.messageRevision || null,
            latestMessageId: input?.latestMessageId || null,
            settingsRevision: settings.revision,
            profileRevision: payload.profile.revision, elapsedMs: Date.now() - started,
            sources: [...new Map([
              ...payload.snippets.filter(s => checked.sourceIds.includes(s.sourceId)).map(({ sourceId, name, locator }) => [sourceId, { sourceId, name, locator }]),
              ...payload.confirmedRules.filter(r => checked.factIds.includes(r.id)).map(r => [r.id, {
                sourceId: r.sourceId, factId: r.id, name: r.key, locator: '已确认规则', value: r.value }])
            ]).values()] });
        } catch (error) { if (abort.signal.aborted) throw new Error('生成已取消或超时，可以重试'); throw error; }
        finally {
          clearTimeout(timeout); this.requests.delete(requestId);
          if (input && this.conversationRequests.get(input.conversationId) === requestId)
            this.conversationRequests.delete(input.conversationId);
        }
      }
      case 'feedback.save': {
        const generation = this.store.get(args.generationId, 'generation');
        if (!['copied', 'adopted', 'helpful', 'not_helpful'].includes(args.type)) throw new Error('反馈类型无效');
        if (generation.blocked) throw new Error('结果未通过校验，不能标记采纳');
        const finalReply = string(args.finalReply || generation.reply, 2500, '最终回复');
        return this.store.put('feedback', { profileId: generation.profileId, generationId: generation.id, type: args.type,
          finalReply, edited: finalReply !== generation.reply,
          note: string(args.note || '', 1000, '反馈说明', false), mode: generation.mode });
      }
      case 'feedback.delete': this.store.get(args.id, 'feedback'); this.store.remove(args.id, 'feedback'); return true;
      case 'demo.load': {
        return this.store.transaction(() => {
          const p = this.store.put('profile', { name: '示例代运营' });
          const source = this.store.put('source', { profileId: p.id, name: '已确认服务说明（示例）', status: 'confirmed',
            text: '这是演示业务，不是实际报价。基础服务包含上架和日常运营。客户需要配合提供商品资料。不保证具体销售额。每月5000元，无默认优惠。' });
          for (const r of [ { type: 'price', key: '基础服务报价', value: '基础服务每月5000元' },
            { type: 'delivery', key: '基础交付', value: '包含上架和日常运营' },
            { type: 'boundary', key: '承诺边界', value: '不保证具体销售额，无默认优惠' } ])
            this.store.put('rule', { ...r, profileId: p.id, sourceId: source.id, status: 'confirmed', validUntil: '' });
          this.touch(p.id); return p;
        });
      }
      default: throw new Error('不支持的操作');
    }
  }
  close() { for (const controller of this.requests.values()) controller.abort(); this.store.close(); }
}
