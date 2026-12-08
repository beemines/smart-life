(function () {
  'use strict';
  const idPattern = /^[1-9][0-9]{0,18}$/;
  const maxVouchers = 3;
  function cents(value, allowZero) {
    const text = String(value).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(text)) throw new Error('金额须为最多两位小数的人民币金额');
    const [whole, fraction = ''] = text.split('.');
    const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (!Number.isSafeInteger(amount) || amount < (allowZero ? 0 : 1) || amount > 100000000) throw new Error('金额须在0.01至1,000,000元范围内');
    return amount;
  }
  function validId(value) { if (typeof value !== 'string' || !idPattern.test(value)) throw new Error('请输入完整的有效编号'); return value; }
  function refundFields(fields) {
    const amount = cents(fields.amount, false);
    const reason = String(fields.reason || '').trim();
    if (!reason || reason.length > 255) throw new Error('请填写部分退款原因（最多255字）');
    return {amount, reason};
  }
  function data(response) { if (response?.success === false) throw new Error(response.errorMsg || '操作失败'); return response.data; }
  function refundStorageKey(billId) {
    // Reuse the login-session namespace and the logout cleanup already used for orders.
    return typeof util === 'undefined' ? null : `smartlife:order:${util.orderSessionKey()}:checkout-refund:${billId}`;
  }
  window.createCheckout = function (api, onError) {
    return {
      items: [], nextTime: null, nextId: null, hasMore: false, loading: false, listGeneration: 0,
      detail: null, detailOpen: false, merchantDetail: false, detailGeneration: 0, quoteGeneration: 0,
      busy: false, quoting: false, lookup: '', merchant: false, admin: false,
      options: {vouchers: [], merchants: [], platforms: [], hasMoreVouchers: false, nextVoucherId: null}, voucherLoading: false,
      voucherIds: [], merchantId: '', platformId: '', automatic: true, maxVouchers,
      creation: null, refundRequests: {},
      async capabilities() {
        try { const result = data(await api.get('/checkout/capabilities')); this.merchant = result.merchant === true; this.admin = result.admin === true; }
        catch (e) { onError(String(e)); }
      },
      async create(shopId, total, excluded) {
        if (this.busy) return;
        try {
          const payload = {shopId: validId(shopId), total: cents(total, false), excluded: cents(excluded, true)};
          if (payload.excluded > payload.total) throw new Error('不参与优惠金额不能超过消费总额');
          const fingerprint = JSON.stringify(payload);
          if (!this.creation || this.creation.fingerprint !== fingerprint) this.creation = {fingerprint, key: crypto.randomUUID()};
          this.busy = true;
          this.detail = data(await api.post('/checkout/bills', {...payload, requestKey: this.creation.key}));
          this.detailOpen = true;
        } catch (e) { onError(String(e)); }
        finally { this.busy = false; }
      },
      async load(reset) {
        if (!reset && (this.loading || !this.hasMore)) return;
        if (reset) { this.listGeneration++; this.items = []; this.nextTime = null; this.nextId = null; this.hasMore = false; }
        const generation = this.listGeneration;
        const params = {limit: 10};
        if (this.nextTime && this.nextId) Object.assign(params, {beforeTime: this.nextTime, beforeId: this.nextId});
        this.loading = true;
        try {
          const page = data(await api.get('/checkout/bills', {params}));
          if (generation !== this.listGeneration) return;
          const known = new Set(this.items.map(item => item.id));
          this.items = this.items.concat(page.items.filter(item => !known.has(item.id)));
          this.nextTime = page.nextTime; this.nextId = page.nextId; this.hasMore = page.hasMore;
        } catch (e) { if (generation === this.listGeneration) onError(String(e)); }
        finally { if (generation === this.listGeneration) this.loading = false; }
      },
      selectionChanged() {
        this.quoteGeneration++; this.quoting = false;
        if (this.detail) this.detail.quote = null;
      },
      voucherDisabled(voucher) {
        return voucher.eligible === false || typeof voucher.id !== 'string' || !idPattern.test(voucher.id)
          || (this.voucherIds.length >= maxVouchers && !this.voucherIds.includes(voucher.id));
      },
      toggleVoucher(voucher, checked) {
        if (this.busy || this.merchantDetail || !this.detail?.canQuote || this.voucherDisabled(voucher)) return;
        const selected = this.voucherIds.includes(voucher.id);
        if (checked === selected) return;
        this.voucherIds = checked ? this.voucherIds.concat(voucher.id) : this.voucherIds.filter(id => id !== voucher.id);
        this.selectionChanged();
      },
      close() { this.detailGeneration++; this.selectionChanged(); this.voucherLoading = false; this.voucherIds = []; this.detail = null; this.detailOpen = false; },
      async open(id, merchant) {
        if (this.busy) return;
        this.close(); const generation = this.detailGeneration;
        this.merchantDetail = !!merchant;
        this.merchantId = ''; this.platformId = ''; this.automatic = true;
        this.options = {vouchers: [], merchants: [], platforms: [], hasMoreVouchers: false, nextVoucherId: null};
        try {
          const bill = data(await api.get('/checkout/' + (merchant ? 'merchant/' : '') + 'bills/' + encodeURIComponent(validId(id))));
          if (generation !== this.detailGeneration) return;
          this.detail = bill; this.detailOpen = true;
          if (merchant && bill.state === 'PAID' && !this.refundRequests[id]) {
            let pending;
            try { pending=JSON.parse(sessionStorage.getItem(refundStorageKey(id))); } catch { /* Storage may be unavailable. */ }
            this.refundRequests[id]=Array.isArray(pending) ? pending : [];
          }
          if (!merchant && bill.canQuote) {
            // Selections start empty; an earlier token must not describe different choices.
            this.detail.quote = null;
            const options = data(await api.get('/checkout/bills/' + encodeURIComponent(id) + '/options'));
            if (generation === this.detailGeneration) this.options = options;
          }
        } catch (e) { if (generation === this.detailGeneration) { this.selectionChanged(); onError(String(e)); } }
      },
      async lookupBill() { await this.open(this.lookup.trim(), true); },
      async loadMoreVouchers() {
        if (this.voucherLoading || this.busy || this.merchantDetail || !this.detail?.canQuote || !this.options.hasMoreVouchers || !this.options.nextVoucherId) return;
        const id = this.detail.id, generation = this.detailGeneration;
        const cursor = this.options.nextVoucherId;
        this.voucherLoading = true;
        try {
          const page = data(await api.get('/checkout/bills/' + encodeURIComponent(id) + '/options', {params: {beforeVoucherId: cursor}}));
          if (generation !== this.detailGeneration || this.detail?.id !== id) return;
          const known = new Set(this.options.vouchers.map(v => v.id));
          this.options.vouchers = this.options.vouchers.concat(page.vouchers.filter(v => !known.has(v.id)));
          this.options.hasMoreVouchers = page.hasMoreVouchers;
          this.options.nextVoucherId = page.nextVoucherId;
        } catch (e) { if (generation === this.detailGeneration && this.detail?.id === id) onError(String(e)); }
        finally { if (generation === this.detailGeneration) this.voucherLoading = false; }
      },
      async quote() {
        if (this.busy || !this.detail?.canQuote || this.merchantDetail) return;
        const id = this.detail.id, generation = ++this.quoteGeneration, detailGeneration = this.detailGeneration;
        this.detail.quote = null; this.quoting = true;
        try {
          const result = data(await api.post('/checkout/bills/' + encodeURIComponent(id) + '/quote', {
            voucherIds: this.voucherIds.slice(), automatic: this.automatic,
            merchantId: this.automatic ? null : this.merchantId || null, platformId: this.automatic ? null : this.platformId || null
          }));
          if (generation === this.quoteGeneration && detailGeneration === this.detailGeneration && this.detail?.id === id) this.detail = result;
        } catch (e) { if (generation === this.quoteGeneration && detailGeneration === this.detailGeneration) onError(String(e)); }
        finally { if (generation === this.quoteGeneration) this.quoting = false; }
      },
      get pendingRefund() {
        return this.merchantDetail && this.detail?.state === 'PAID'
          ? this.refundRequests[this.detail.id]?.at(-1) ?? null : null;
      },
      saveRefundRequests(billId, requests) {
        this.refundRequests[billId]=requests;
        try {
          const key=refundStorageKey(billId);
          if (key) requests.length ? sessionStorage.setItem(key, JSON.stringify(requests)) : sessionStorage.removeItem(key);
        } catch { /* Memory still preserves the request in the current page. */ }
      },
      async action(action, fields = {}) {
        if (action === 'refund') return this.refund(fields);
        const permission = {pay: 'canPay', cancel: 'canCancel', confirm: 'canConfirm', reverse: 'canReverse'}[action];
        if (!permission || this.busy || this.quoting || !this.detail?.[permission]) return;
        const id = this.detail.id, generation = this.detailGeneration, merchant = this.merchantDetail;
        let body = {};
        try {
          if (action === 'pay') {
            if (merchant || !this.detail.quote?.token || Date.parse(this.detail.quote.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(this.detail.quote.expiresAt))) throw new Error('报价已过期，请重新试算并确认');
            body = {token: this.detail.quote.token};
          }
          if (action === 'confirm') {
            if (!merchant) return;
            body = {total: cents(fields.total, false), excluded: cents(fields.excluded, true)};
            if (body.excluded > body.total) throw new Error('不参与优惠金额不能超过消费总额');
          }
          if (action === 'reverse') { if (!merchant) return; body = {reason: String(fields.reason || '').trim()}; if (!body.reason) throw new Error('请填写全额撤销原因'); }
          this.busy = true;
          const result = data(await api.post('/checkout/' + (merchant ? 'merchant/' : '') + 'bills/' + encodeURIComponent(id) + '/' + action, body));
          if (generation === this.detailGeneration) { this.selectionChanged(); this.detail = result; }
          await this.load(true);
        } catch (e) {
          onError(String(e));
          if (this.busy) {
            try {
              const refreshed = data(await api.get('/checkout/' + (merchant ? 'merchant/' : '') + 'bills/' + encodeURIComponent(id)));
              if (generation === this.detailGeneration) {
                this.selectionChanged(); this.detail = refreshed;
                // A different tab may have replaced the quote. Never pay a token not quoted for these controls.
                if (!merchant && refreshed.canQuote) this.detail.quote = null;
              }
              await this.load(true);
            } catch (refreshError) { if (generation === this.detailGeneration) this.close(); }
          }
        } finally { this.busy = false; }
      },
      async refund(fields) {
        if (this.busy || !this.merchantDetail || this.detail?.state !== 'PAID' || (!this.detail.canRefund && !this.pendingRefund)) return false;
        const id = this.detail.id, generation = this.detailGeneration;
        let requestKey;
        try {
          const payload = refundFields(fields);
          const requests = this.refundRequests[id] || [];
          const existing = requests.find(r=>r.amount === payload.amount && r.reason === payload.reason);
          if (!existing && (!this.detail.canRefund || payload.amount >= this.detail.refundable)) {
            throw new Error('部分退款须低于当前未退补付款；退回全部补付款请用全额撤销');
          }
          if (!existing && requests.length >= 8) throw new Error('请先核对或重试已有的待确认退款');
          requestKey = existing?.key ?? crypto.randomUUID();
          if (!existing) this.saveRefundRequests(id,[...requests,{...payload,key:requestKey}]);
          this.busy = true;
          const result = data(await api.post('/checkout/merchant/bills/' + encodeURIComponent(id) + '/refund', {...payload, requestKey}, {keepBusinessStatus:true}));
          this.saveRefundRequests(id,this.refundRequests[id].filter(r=>r.key!==requestKey));
          if (generation === this.detailGeneration) this.detail = result;
          await this.load(true);
          return true;
        } catch (e) {
          if (this.busy) {
            // A timeout may occur after a commit. Refresh the balance but retain the exact request key.
            if (e?.response?.status===400) this.saveRefundRequests(id,this.refundRequests[id].filter(r=>r.key!==requestKey));
            try {
              const refreshed = data(await api.get('/checkout/merchant/bills/' + encodeURIComponent(id)));
              if (generation === this.detailGeneration) this.detail = refreshed;
              await this.load(true);
            } catch { /* Keep the detail open so the same request can be retried. */ }
          }
          onError(e?.response?.data?.errorMsg || String(e));
          return false;
        } finally { this.busy = false; }
      }
    };
  };
  const helpers = {
    money(v) { return v == null ? '—' : '￥' + (v / 100).toFixed(2); },
    time(v) { return v ? new Date(v).toLocaleString('zh-CN', {hour12: false}) : '—'; },
    state(v) { return {DRAFT:'待商户确认',CONFIRMED:'待支付',PAID:'已结账核销',REVERSED:'已全额撤销',CANCELLED:'已取消'}[v] || v; },
    ruleText(r) {
      if (r.face != null) return '最低可优惠消费额' + this.money(r.threshold) + ' · 叠加门店：' + (r.stackMerchant ? '是':'否') + ' · 叠加平台：' + (r.stackPlatform ? '是':'否');
      return (r.kind === 'DISCOUNT' ? '需付比例' + r.payableBps + '/10000' : '减' + this.money(r.reduction)) + ' · 门槛' + this.money(r.threshold) + (r.cap ? ' · 封顶' + this.money(r.cap) : '') + ' · 叠加门店/代金券/平台：' + [r.stackMerchant,r.stackVoucher,r.stackPlatform].map(v=>v ? '是' : '否').join('/');
    }
  };
  window.SmartLifeBillCreate = {
    props: ['shopId'],
    data() { return {open: false, total: '', excluded: '0', client: window.createCheckout(axios, e=>this.$message.error(e))}; },
    methods: helpers,
    template: `<section class="checkout-entry"><el-button type="primary" @click="open=true">到店买单</el-button><span>商户确认消费金额后即可结账</span>
      <el-dialog v-model="open" title="创建到店消费账单" width="min(94vw,560px)">
        <div class="checkout-form"><p>请填写消费金额，商户确认后即可在线支付并核销。</p>
        <label>消费总额（元）<input v-model="total" inputmode="decimal" :disabled="client.busy || !!client.detail" aria-label="消费总额"></label>
        <label>不参与优惠金额（元）<input v-model="excluded" inputmode="decimal" :disabled="client.busy || !!client.detail" aria-label="不参与优惠金额"></label>
        <el-button v-if="!client.detail" :loading="client.busy" @click="client.create(shopId,total,excluded)">保存待确认账单</el-button>
        <div v-if="client.detail" role="status"><strong>账单已保存 · {{state(client.detail.state)}}</strong><p>账单号：{{client.detail.id}}</p><p>请向本店商户出示账单号确认金额。</p><a href="/info.html#orders">查看消费账单 / 去支付</a></div>
        <p class="orders-note">网络超时可重试原金额，使用同一请求编号查询创建结果。</p></div>
      </el-dialog></section>`
  };
  window.SmartLifeCheckoutPanel = {
    data() { return {client: window.createCheckout(axios, e=>this.$message.error(e)), confirmTotal:'', confirmExcluded:'0', reason:'', refundAmount:'', refundReason:'', ruleBusy:false, rules:[], ruleShop:'', rule:{title:'',scope:'MERCHANT',kind:'FULL_REDUCTION',threshold:'0',reduction:'1',payableBps:'9000',cap:'0',priority:'0',stackMerchant:true,stackVoucher:true,stackPlatform:true,beginTime:'',endTime:'',active:true}, grantRule:'',grantUser:'',grantKey:null,revokeId:''}; },
    created() { this.client.load(true); this.client.capabilities(); },
    beforeUnmount() { this.client.close(); this.client.listGeneration++; },
    computed: {
      calculation() { return this.client.detail?.settlement?.calculation || this.client.detail?.quote?.calculation; },
      voucherLines() { return Array.isArray(this.calculation?.voucherLines) ? this.calculation.voucherLines : []; },
      platformRules() {
        return (this.rules || []).filter(r => r.scope === 'PLATFORM');
      },
      detailStatus() {
        const bill = this.client.detail;
        if (!bill) return '';
        return bill.state === 'PAID' && bill.partialRefunded > 0 ? '已部分退款' : this.state(bill.state);
      }
    },
    methods: {
      ...helpers,
      async openBill(id, merchant) { await this.client.open(id,merchant); this.fillConfirmation(); },
      // End the current detail session on the user's action, not after the leave animation.
      closeDetail() { this.client.close(); },
      fillConfirmation() {
        const bill=this.client.detail, pending=this.client.pendingRefund;
        if(bill){this.confirmTotal=(bill.total/100).toFixed(2);this.confirmExcluded=(bill.excluded/100).toFixed(2);}
        this.reason = '';
        this.refundAmount = pending ? (pending.amount/100).toFixed(2) : '';
        this.refundReason = pending?.reason || '';
      },
      async lookup() { await this.client.lookupBill(); this.fillConfirmation(); },
      async act(action) {
        const generation = this.client.detailGeneration;
        const fields = {total:this.confirmTotal,excluded:this.confirmExcluded,reason:this.reason};
        const messages={pay:'确认按当前服务端报价支付并核销？所选代金券均整张核销，未用面值不找零。',cancel:'确认取消此消费账单？',confirm:'确认本店消费总额及不参与优惠金额？将使旧报价失效。',reverse:'确认全额撤销？将退回剩余未退的实付金额，并恢复原券使用资格；券有效期不延长。'};
        if (action === 'refund') {
          const pending = this.client.pendingRefund;
          fields.amount = pending && !this.client.detail.canRefund ? (pending.amount/100).toFixed(2) : this.refundAmount;
          fields.reason = pending && !this.client.detail.canRefund ? pending.reason : this.refundReason;
          try {
            const {amount} = refundFields(fields);
            messages.refund = '确认提交 ' + this.money(amount) + ' 的部分退款？仅退本次实付余额，不恢复用券资格。';
          } catch (e) { this.$message.error(String(e)); return; }
        }
        try { await this.$confirm(messages[action],'确认操作',{confirmButtonText:'确认',cancelButtonText:'返回',customClass:'checkout-confirm-dialog'}); } catch(e){return;}
        if (generation !== this.client.detailGeneration) return;
        const done = await this.client.action(action,fields);
        if (generation !== this.client.detailGeneration) return;
        if (action === 'refund' && done) {
          this.refundAmount = ''; this.refundReason = '';
        }
        const expectedState = {pay:'PAID', cancel:'CANCELLED', confirm:'CONFIRMED', reverse:'REVERSED'}[action];
        if ((action === 'refund' && done) || (expectedState && this.client.detail?.state === expectedState)) {
          await this.$nextTick(() => {
            if (generation === this.client.detailGeneration && this.$refs.detailBody) this.$refs.detailBody.scrollTop = 0;
          });
        }
      },
      async loadRules() { if(this.ruleBusy)return;this.ruleBusy=true;try{this.rules=data(await axios.get('/checkout/rules',{params:{shopId:validId(this.ruleShop.trim())}}));}catch(e){this.$message.error(String(e));}finally{this.ruleBusy=false;} },
      async saveRule() {
        if(this.ruleBusy)return;this.ruleBusy=true;
        try {
          const r=this.rule;
          if(!r.title.trim())throw new Error('请填写规则名称');
          if(!r.beginTime || !r.endTime)throw new Error('请填写规则起止时间');
          const body={...r,shopId:validId(this.ruleShop.trim()),threshold:cents(r.threshold,true),reduction:r.kind==='FULL_REDUCTION'?cents(r.reduction,false):0,payableBps:r.kind==='DISCOUNT'?Number(r.payableBps):0,cap:r.kind==='DISCOUNT'?cents(r.cap,true):0,priority:Number(r.priority),beginTime:new Date(r.beginTime).toISOString(),endTime:new Date(r.endTime).toISOString()};
          if(!Number.isInteger(body.priority)||!Number.isInteger(body.payableBps)||(r.kind==='DISCOUNT'&&(body.payableBps<1||body.payableBps>9999)))throw new Error('优先级及折扣基点必须为有效整数');
          await axios.post('/checkout/rules',body);this.rule.id=undefined;this.$message.success('规则已保存');
        } catch(e){this.$message.error(String(e));}finally{this.ruleBusy=false;}
        await this.loadRules();
      },
      editRule(r) { this.rule={...r,threshold:(r.threshold/100).toFixed(2),reduction:(r.reduction/100).toFixed(2),cap:(r.cap/100).toFixed(2),beginTime:r.beginTime?new Date(new Date(r.beginTime).getTime()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16):'',endTime:r.endTime?new Date(new Date(r.endTime).getTime()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16):''}; },
      useRuleForGrant(r) { this.grantRule = String(r.id); this.$message.success('已填入平台规则编号：' + r.id); },
      async grant() { if(this.ruleBusy)return;this.ruleBusy=true;try{const ruleId=validId(this.grantRule.trim()),userId=validId(this.grantUser.trim());const fingerprint=ruleId+':'+userId;if(this.grantKey?.fingerprint!==fingerprint)this.grantKey={fingerprint,key:crypto.randomUUID()};const coupon=data(await axios.post('/checkout/coupons',{ruleId,userId,requestKey:this.grantKey.key}));this.$message.success('已发放平台券：'+coupon.id);}catch(e){this.$message.error(String(e));}finally{this.ruleBusy=false;} },
      async revoke() { if(this.ruleBusy)return;this.ruleBusy=true;try{await axios.post('/checkout/coupons/'+validId(this.revokeId.trim())+'/revoke',{});this.$message.success('平台券已撤销');}catch(e){this.$message.error(String(e));}finally{this.ruleBusy=false;} }
    },
    template: `<section class="checkout-panel">
      <div class="orders-toolbar"><h3>消费账单</h3><el-button :loading="client.loading" @click="client.load(true)">刷新消费账单</el-button></div>
      <p class="orders-note">到店消费由商户确认后再支付核销；历史券仅支持原核销流程。</p>
      <p v-if="!client.loading && !client.items.length">暂无消费账单，可从商户详情发起到店买单。</p>
      <article class="order-card" v-for="bill in client.items" :key="bill.id"><div><strong>{{bill.shopName}}</strong><span>{{state(bill.state)}}</span></div><p>消费 {{money(bill.total)}} · 不参与优惠 {{money(bill.excluded)}}</p><small>账单号：{{bill.id}}</small><div><small>{{time(bill.createdAt)}}</small><el-button :disabled="client.busy" @click="openBill(bill.id,false)">查看消费账单</el-button></div></article>
      <el-button v-if="client.hasMore" :loading="client.loading" @click="client.load(false)">加载更多账单</el-button>
      <section v-if="client.merchant || client.admin" class="merchant-panel"><h4>商户消费账单</h4><p class="orders-note">查询并确认有权限管理的店铺账单。已结账可全额撤销，满足余额条件时也可部分退款。</p><el-input v-model="client.lookup" placeholder="输入完整消费账单号" aria-label="消费账单号" @keyup.enter="lookup"></el-input><el-button :disabled="client.busy" @click="lookup">查询消费账单</el-button>
      <details class="checkout-rules"><summary>优惠规则管理</summary><div class="checkout-form">
        <label>店铺编号<input v-model="ruleShop" aria-label="规则店铺编号"></label><el-button :loading="ruleBusy" @click="loadRules">读取规则</el-button>
        <article v-for="r in rules" :key="r.id" class="order-card"><div><strong>{{r.title}}</strong><span>{{r.active ? '启用':'停用'}}</span></div><small>规则编号：{{r.id}}</small><p>{{r.scope}} · {{ruleText(r)}}</p><el-button v-if="r.scope==='MERCHANT'||client.admin" @click="editRule(r)">编辑规则</el-button><el-button v-if="client.admin && r.scope==='PLATFORM'" @click="useRuleForGrant(r)">用于发券</el-button></article>
        <label>规则名称<input v-model="rule.title"></label><div class="checkout-field"><span>类型</span><el-select v-model="rule.scope" class="checkout-select" aria-label="规则类型"><el-option value="MERCHANT" label="本店促销"></el-option><el-option v-if="client.admin" value="PLATFORM" label="平台券模板（管理员）"></el-option></el-select></div>
        <div class="checkout-field"><span>优惠形式</span><el-select v-model="rule.kind" class="checkout-select" aria-label="优惠形式"><el-option value="FULL_REDUCTION" label="满减"></el-option><el-option value="DISCOUNT" label="折扣"></el-option></el-select></div>
        <label>最低可优惠金额（元）<input v-model="rule.threshold" inputmode="decimal"></label><label v-if="rule.kind==='FULL_REDUCTION'">减免金额（元）<input v-model="rule.reduction" inputmode="decimal"></label><label v-else>需付基点（9000为九折，1至9999）<input v-model="rule.payableBps" inputmode="numeric"></label>
        <label v-if="rule.kind==='DISCOUNT'">优惠封顶（元，0为不限）<input v-model="rule.cap" inputmode="decimal"></label><label>优先级<input v-model="rule.priority" inputmode="numeric"></label><label>开始时间（本地）<input type="datetime-local" v-model="rule.beginTime"></label><label>结束时间（本地）<input type="datetime-local" v-model="rule.endTime"></label>
        <label><input type="checkbox" v-model="rule.stackMerchant">允许叠加门店促销</label><label><input type="checkbox" v-model="rule.stackVoucher">允许叠加已购代金券</label><label><input type="checkbox" v-model="rule.stackPlatform">允许叠加平台券</label><label><input type="checkbox" v-model="rule.active">启用</label><el-button :loading="ruleBusy" @click="saveRule">保存{{rule.id?'新版本':'规则'}}</el-button>
      </div></details>
      <details v-if="client.admin" class="checkout-rules"><summary>管理员平台券发放 / 撤销</summary><div class="checkout-form"><div v-if="platformRules.length" class="checkout-field"><span>快速选择已读取的平台规则</span><el-select v-model="grantRule" class="checkout-select" placeholder="请选择或下方手动输入" clearable aria-label="选择平台规则"><el-option v-for="r in platformRules" :key="r.id" :value="String(r.id)" :label="r.title + '（编号 ' + r.id + '）'"></el-option></el-select></div><label>平台规则编号<input v-model="grantRule" placeholder="输入平台规则编号或上方选择"></label><label>用户编号<input v-model="grantUser"></label><el-button :loading="ruleBusy" @click="grant">发放单店平台券</el-button><p class="orders-note">重复提交同一用户/模板将返回原发放结果，保留规则快照。</p><label>撤销未用平台券编号<input v-model="revokeId"></label><el-button :loading="ruleBusy" @click="revoke">撤销未用权益</el-button></div></details></section>
      <el-dialog :model-value="client.detailOpen" :before-close="closeDetail" class="checkout-detail-dialog" title="消费账单详情" width="min(94vw,680px)" align-center append-to-body>
        <template #header>
          <div class="checkout-dialog-heading">
            <h2 class="el-dialog__title">消费账单详情</h2>
            <span v-if="client.detail" class="checkout-state" :data-state="client.detail.state" role="status">{{detailStatus}}</span>
          </div>
        </template>
        <div v-if="client.detail" ref="detailBody" class="order-details checkout-form checkout-detail-scroll">
        <div class="checkout-overview">
          <strong>{{client.detail.shopName}}</strong>
          <p class="checkout-bill-id">账单号：{{client.detail.id}}</p>
          <dl>
            <div><dt>消费总额</dt><dd>{{money(client.detail.total)}}</dd></div>
            <div><dt>不参与优惠</dt><dd>{{money(client.detail.excluded)}}</dd></div>
            <div v-if="calculation && client.detail.state !== 'CONFIRMED'"><dt>原实付金额</dt><dd>{{money(calculation.payable)}}</dd></div>
          </dl>
        </div>
        <dl v-if="(client.detail.state==='PAID' || client.detail.state==='REVERSED') && (client.detail.partialRefunded != null || client.detail.reversal)" class="checkout-refund-summary checkout-breakdown" aria-label="退款汇总">
          <template v-if="client.detail.partialRefunded != null"><dt>累计部分退款</dt><dd>{{money(client.detail.partialRefunded)}}</dd></template>
          <template v-if="client.detail.refundable != null"><dt>剩余未退金额</dt><dd>{{money(client.detail.refundable)}}</dd></template>
          <template v-if="client.detail.reversal"><dt>全额撤销退回</dt><dd>{{money(client.detail.reversal.refundAmount)}}</dd>
          <dt v-if="client.detail.reversalReason">撤销原因</dt><dd v-if="client.detail.reversalReason" class="checkout-refund-reason">{{client.detail.reversalReason}}</dd></template>
        </dl>
        <p v-if="client.detail.state==='CONFIRMED'">支付截止：{{time(client.detail.payDeadline)}}</p>
        <p v-if="client.detail.state==='REVERSED'" class="orders-note">已全额撤销，已退回剩余未退实付金额并恢复权益。购券款未退，面值不折现；原有效期不延长，过期或已撤销权益仍不可用。以上保留原结算快照。</p>
        <p v-if="client.detail.state==='DRAFT'" class="orders-note">请出示账单号，由本店商户确认金额后再试算。</p>
        <template v-if="client.merchantDetail && client.detail.canConfirm"><label>确认消费总额（元）<input v-model="confirmTotal" inputmode="decimal"></label><label>确认不参与优惠金额（元）<input v-model="confirmExcluded" inputmode="decimal"></label><el-button :disabled="client.busy" @click="act('confirm')">确认 / 修改消费金额</el-button></template>
        <template v-if="!client.merchantDetail && client.detail.canQuote"><fieldset :disabled="client.busy"><legend>选择优惠</legend>
          <div class="checkout-voucher-picker" role="group" aria-label="已购代金券">
            <strong>已购代金券</strong><span class="checkout-voucher-count" aria-live="polite">已选 {{client.voucherIds.length}} / {{client.maxVouchers}} 张</span>
            <p class="orders-note">可选同店已购券，每张整张核销、不找零。系统按门槛从高到低试算，每张按抵扣前余额校验；同门槛先用订单号较小的券。</p>
            <p v-if="!client.options.vouchers.length" class="orders-note">暂无可选已购券，可直接试算其他优惠。</p>
            <label v-for="v in client.options.vouchers" :key="v.id" class="checkout-voucher-choice" :class="{'is-selected':client.voucherIds.includes(v.id)}">
              <input type="checkbox" :value="v.id" :checked="client.voucherIds.includes(v.id)" :disabled="client.voucherDisabled(v)" @change="client.toggleVoucher(v,$event.target.checked)">
              <span><strong>{{v.title}}</strong><small>已付 {{money(v.price)}} / 面值 {{money(v.face)}} · 订单号 {{v.id}}</small><small>{{ruleText(v)}}<template v-if="v.disabledReason"> · {{v.disabledReason}}</template></small></span>
            </label>
          </div>
          <el-button v-if="client.options.hasMoreVouchers" :loading="client.voucherLoading" :disabled="client.busy || client.voucherLoading" @click="client.loadMoreVouchers()">加载更多已购券</el-button>
          <label><input type="checkbox" v-model="client.automatic" @change="client.selectionChanged()">免费门店促销和平台券自动择优；已购券由您明确选择</label>
          <template v-if="!client.automatic"><div class="checkout-field"><span>门店促销</span><el-select v-model="client.merchantId" class="checkout-select" @change="client.selectionChanged()"><el-option value="" label="不使用"></el-option><el-option v-for="r in client.options.merchants" :key="r.id" :value="r.id" :disabled="r.eligible===false" :label="r.title + (r.disabledReason ? ' ' + r.disabledReason : '')"></el-option></el-select></div><div class="checkout-field"><span>平台券</span><el-select v-model="client.platformId" class="checkout-select" @change="client.selectionChanged()"><el-option value="" label="不使用"></el-option><el-option v-for="r in client.options.platforms" :key="r.id" :value="r.id" :disabled="r.eligible===false" :label="r.title + (r.disabledReason ? ' ' + r.disabledReason : '')"></el-option></el-select></div></template>
          <p v-for="r in client.options.merchants.concat(client.options.platforms)" :key="r.id" class="orders-note">{{r.title}}：{{ruleText(r)}} {{r.disabledReason}}</p>
        </fieldset><el-button :loading="client.quoting" :disabled="client.busy" @click="client.quote()">服务端试算优惠</el-button></template>
        <dl v-if="calculation" class="checkout-breakdown"><dt>原消费</dt><dd>{{money(calculation.total)}}</dd><dt>不参与优惠</dt><dd>{{money(calculation.excluded)}}</dd><dt>可优惠基数</dt><dd>{{money(calculation.eligible)}}</dd><dt>门店促销优惠</dt><dd>−{{money(calculation.merchantDiscount)}}</dd><dt>代金券门槛基数</dt><dd>{{money(calculation.eligible-calculation.merchantDiscount)}}</dd><dt>代金券抵扣</dt><dd>−{{money(calculation.voucherDeduction)}}</dd><dt>券未用面值（不找零）</dt><dd>{{money(calculation.unusedVoucherValue)}}</dd><dt>平台券门槛基数</dt><dd>{{money(calculation.eligible-calculation.merchantDiscount-calculation.voucherDeduction)}}</dd><dt>平台优惠</dt><dd>−{{money(calculation.platformDiscount)}}</dd><dt>已付购券成本（不重复收费）</dt><dd>{{money(calculation.previousPaid)}}</dd><dt class="checkout-total">本次应付</dt><dd class="checkout-total">{{money(calculation.payable)}}</dd><dt>累计现金成本</dt><dd>{{money(calculation.totalCash)}}</dd><dt>相对原消费现金节省（可能为负）</dt><dd>{{money(calculation.cashSaving)}}</dd></dl>
        <section v-if="voucherLines.length" class="checkout-voucher-lines" aria-label="已购代金券抵扣明细">
          <h4>代金券抵扣明细（按实际抵扣顺序）</h4>
          <ol><li v-for="v in voucherLines" :key="v.id" :data-voucher-id="v.id">
            <strong>券订单号：{{v.id}}</strong>
            <dl class="checkout-voucher-amounts"><dt>抵扣前余额</dt><dd>{{money(v.base)}}</dd><dt>使用门槛</dt><dd>{{money(v.threshold)}}</dd><dt>已付购券款</dt><dd>{{money(v.price)}}</dd><dt>面值</dt><dd>{{money(v.face)}}</dd><dt>本券抵扣</dt><dd>{{money(v.deduction)}}</dd><dt>未用面值（不找零）</dt><dd>{{money(v.unused)}}</dd></dl>
          </li></ol>
        </section>
        <p v-if="client.detail.state==='CONFIRMED' && client.detail.quote">报价截止：{{time(client.detail.quote.expiresAt)}}；修改选择后须重新试算。</p>
        <p class="orders-note">金额和可操作状态由服务器校验；零补付也需明确确认。网络超时请刷新原账单核对结果。</p>
        <el-button v-if="!client.merchantDetail && client.detail.canCancel" :disabled="client.busy" @click="act('cancel')">取消消费账单</el-button>
        <fieldset v-if="client.merchantDetail && (client.detail.canRefund || client.pendingRefund)" class="checkout-refund-form" :disabled="client.busy">
          <legend>部分退款</legend>
          <p class="orders-note">仅退本次实付余额，不恢复权益。退回全部剩余金额请用全额撤销。</p>
          <template v-if="client.detail.canRefund">
            <label>部分退款金额（元）<input v-model="refundAmount" inputmode="decimal" aria-label="部分退款金额" :placeholder="'最高 '+money(client.detail.refundable-1)"></label>
            <label>部分退款原因<input v-model="refundReason" maxlength="255" aria-label="部分退款原因"></label>
          </template>
          <p v-if="client.pendingRefund" class="orders-note" role="status">上次请求结果待确认：{{money(client.pendingRefund.amount)}} · {{client.pendingRefund.reason}}。保留原金额和原因重试不会重复退款。</p>
          <el-button :disabled="client.busy" @click="act('refund')">{{client.detail.canRefund?'确认部分退款':'重试原退款请求'}}</el-button>
        </fieldset>
        <template v-if="client.merchantDetail && client.detail.canReverse"><label>全额撤销原因<input v-model="reason"></label><el-button :disabled="client.busy" @click="act('reverse')">全额撤销消费账单</el-button></template>
        </div>
        <template #footer>
          <div v-if="client.detail" class="checkout-dialog-actions">
            <strong v-if="!client.merchantDetail && client.detail.canPay && client.detail.quote && calculation" class="checkout-footer-total">本次应付 {{money(calculation.payable)}}</strong>
            <el-button :disabled="client.busy || client.quoting" @click="openBill(client.detail.id,client.merchantDetail)">刷新账单详情</el-button>
            <el-button @click="closeDetail">关闭</el-button>
            <el-button v-if="!client.merchantDetail && client.detail.canPay" type="primary" :disabled="client.busy || client.quoting || !client.detail.quote" @click="act('pay')">确认支付并核销</el-button>
          </div>
        </template>
      </el-dialog>
    </section>`
  };
})();
