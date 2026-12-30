/* Supabase JS v2 client. Set URL and anon key in config.js. */
(() => {
  const cfg = window.APP_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const client = window.supabase && cfg.url && cfg.anonKey
    ? window.supabase.createClient(cfg.url, cfg.anonKey)
    : null;
  let currentUser = null;
  let profile = null;
  let requestsCache = [];
  let reviewStage = null;
  let employeeCache = [];
  let includeInactiveLeaveBalances = false;
  let attendanceArchiveCache = null;
  let attendanceArchiveConfirmed = false;

  const say = (id, message, good=false) => { const el=$(id); if(el){el.textContent=message;el.style.color=good?'#28724f':'';} };
  const esc = (s='') => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const dateText = (s) => s ? new Date(s+'T00:00:00').toLocaleDateString('zh-TW') : '—';
  const dateTimeText = (d,t) => `${dateText(d)}${t ? ' '+String(t).slice(0,5) : ''}`;
  async function loadDelegateOptions() {
    const select=$('delegateName');
    select.innerHTML='<option value="">代理人名單載入中…</option>';
    const {data,error}=await client.rpc('get_active_leave_delegates');
    if(error){select.innerHTML=`<option value="">代理人名單載入失敗：${esc(error.message||error.code||'請聯絡管理者')}</option>`;console.error('代理人名單載入失敗：',error);return;}
    const people=data||[];
    select.innerHTML='<option value="">請選擇職務代理人（選填）</option>'+people.map(p=>`<option value="${esc(p.full_name)}">${esc(p.full_name)}｜${esc(p.department||'')}</option>`).join('');
    if(!people.length) select.innerHTML='<option value="">目前沒有其他在職員工</option>';
  }
  const statusText = (s) => ({pending_supervisor:'待部門主管簽核',pending_admin:'待管理者確認',pending_executive:'待經營管理層簽核',approved:'已核准',rejected:'未核准',cancelled:'已取消',cancel_rejected:'取消未核准'}[s]||s);
  const statusClass = (s) => s==='approved'?'approved':s==='rejected'?'rejected':'pending';
  const formatRequest = (r, actions='') => { const shownStatus=r.cancellation_status?.startsWith('pending_cancel_')?({pending_cancel_supervisor:'待主管簽核取消',pending_cancel_admin:'待管理者簽核取消',pending_cancel_executive:'待經營管理層簽核取消'}[r.cancellation_status]):(r.cancellation_status==='cancelled'?'已取消':r.cancellation_status==='cancel_rejected'?'取消未核准':statusText(r.status)); const canCancel=!['rejected','cancelled'].includes(r.status)&&!['cancelled'].includes(r.cancellation_status)&&!String(r.cancellation_status||'').startsWith('pending_cancel_'); const cancelButton=canCancel?`<button class="danger" data-cancel="${r.id}">取消申請</button>`:''; return `<div class="request-row"><div><b>${esc(r.leave_type)}</b><div class="muted">${dateTimeText(r.start_date,r.start_time)} ～ ${dateTimeText(r.end_date,r.end_time)}</div></div><div>${esc(r.hours)} 小時</div><div><span class="status ${statusClass(r.status)}">${shownStatus}</span></div><div class="row-actions">${actions}${cancelButton}</div></div>`; };

  function showApp() { $('loginView').classList.add('hidden'); $('appView').classList.remove('hidden'); }
  function showLogin() { $('appView').classList.add('hidden'); $('loginView').classList.remove('hidden'); }
  function goto(page) {
    document.querySelectorAll('.page').forEach(x=>x.classList.add('hidden'));
    $('page-'+page)?.classList.remove('hidden');
    document.querySelectorAll('.nav-item').forEach(x=>x.classList.toggle('active',x.dataset.page===page));
    const titles={overview:'總覽',apply:'請假申請',history:'我的紀錄',attendance:'上下班打卡',approvals:'待簽核案件',leaveRecords:'全公司請假紀錄',employees:'員工管理',overtime:'加班申請與統計',generalApprovals:'一般簽核申請',certificateArchive:'證照歸檔',attendanceArchive:'出勤歸檔管理'};
    $('pageTitle').textContent=titles[page]||'總覽';
    if(page==='history') loadRequests();
    if(page==='attendance') loadAttendance();
    if(page==='approvals'){ loadApprovals(); loadGeneralApprovalInbox(); }
    if(page==='leaveRecords') loadAllLeaveRecords();
    if(page==='employees') loadEmployees();
    if(page==='leaveBalance') loadLeaveBalanceStats();
    if(page==='overtime') loadOvertime();
    if(page==='generalApprovals') loadGeneralApprovals();
    if(page==='certificateArchive') loadCertificateArchive();
    if(page==='attendanceArchive') loadAttendanceArchive();
  }
  async function loadProfile() {
    const {data,error}=await client.from('employee_profiles').select('*').eq('user_id',currentUser.id).maybeSingle();
    if(error) throw new Error('無法驗證員工帳號狀態，請重新登入或聯絡系統管理者。');
    if(!data || data.is_active!==true) throw new Error('此員工帳號目前已停用，無法使用系統；如需恢復請聯絡管理者。');
    profile=data;
    await loadDelegateOptions();
    $('userName').textContent=profile.full_name;
    $('sideUser').textContent=profile.full_name+(profile.job_title?'｜'+profile.job_title:'')+'｜'+profile.department;
    $('welcomeName').textContent=profile.full_name;
    $('userInitial').textContent=(profile.full_name||'員').slice(0,1);
    const canApprove=['department_manager','admin'].includes(profile.role);
    $('approvalsNav').classList.toggle('hidden',!canApprove);
    $('employeesNav').classList.toggle('hidden',profile.role!=='admin');
    $('leaveBalanceNav').classList.toggle('hidden',profile.role!=='admin');
    $('leaveRecordsNav').classList.toggle('hidden',profile.role!=='admin');
    $('attendanceArchiveNav').classList.toggle('hidden',profile.role!=='admin');
    $('certificateArchiveNav').classList.remove('hidden');
    $('certificateArchiveManagement').classList.toggle('hidden',!(profile.role==='admin'||['JIN201001','JIN210823'].includes(profile.employee_no)));
    if(profile.must_change_password) $('passwordDialog').showModal();
  }
  let monthlySummaryRequests=[];
  let monthlySummaryOvertime=[];
  function setupMonthlySummaryFilters() {
    const now=new Date();
    const yearSelect=$('monthlySummaryYear');
    const monthSelect=$('monthlySummaryMonth');
    if(!yearSelect.options.length) {
      const currentYear=now.getFullYear();
      const firstYear=2026;
      const lastYear=Math.max(currentYear+10,2031);
      yearSelect.innerHTML=Array.from({length:lastYear-firstYear+1},(_,i)=>firstYear+i)
        .map(year=>'<option value="'+year+'">'+year+' 年</option>').join('');
      monthSelect.innerHTML=Array.from({length:12},(_,i)=>i+1)
        .map(month=>'<option value="'+month+'">'+month+' 月</option>').join('');
    }
    if(!yearSelect.value) yearSelect.value=String(now.getFullYear());
    if(!monthSelect.value) monthSelect.value=String(now.getMonth()+1);
  }
  function renderMonthlyPersonalSummary() {
    const year=Number($('monthlySummaryYear').value);
    const month=Number($('monthlySummaryMonth').value);
    if(!year||!month) return;
    const monthStart=year+'-'+String(month).padStart(2,'0')+'-01';
    const monthEnd=new Date(year,month,0).toLocaleDateString('sv-SE');
    const approvedInSelectedMonth=monthlySummaryRequests.filter(x=>
      x.status==='approved' && x.start_date>=monthStart && x.start_date<=monthEnd && x.cancellation_status!=='cancelled'
    );
    const sumLeave=type=>approvedInSelectedMonth.filter(x=>x.leave_type===type)
      .reduce((n,x)=>n+Number(x.hours||0),0);
    const sumOvertime=monthlySummaryOvertime.filter(x=>
      x.status==='approved' && x.overtime_date>=monthStart && x.overtime_date<=monthEnd
    ).reduce((n,x)=>n+Number(x.hours||0),0);
    $('monthlyPersonalLeaveValue').textContent=sumLeave('事假').toFixed(1).replace(/\.0$/,'');
    $('monthlyCompLeaveValue').textContent=sumLeave('補休').toFixed(1).replace(/\.0$/,'');
    $('monthlyOvertimeValue').textContent=sumOvertime.toFixed(1).replace(/\.0$/,'');
    $('monthlySummaryTitle').textContent=year+'年'+month+'月個人統計';
  }
  async function loadOverview() {
    const [{data:ledger,error:le},{data:requests,error:re},{data:overtime,error:oe}] = await Promise.all([
      client.from('leave_ledger').select('hours,entry_type,created_at,note').eq('employee_user_id',currentUser.id),
      client.from('leave_requests').select('*').eq('user_id',currentUser.id).order('created_at',{ascending:false}),
      client.from('overtime_requests').select('hours,overtime_date,status').eq('user_id',currentUser.id)
    ]);
    if(le||re||oe) throw new Error((le||re||oe).message);
    monthlySummaryRequests=requests||[];
    monthlySummaryOvertime=overtime||[];
    setupMonthlySummaryFilters();
    renderMonthlyPersonalSummary();
    const balance=(ledger||[]).reduce((n,x)=>n+Number(x.hours),0);
    const used=(ledger||[]).filter(x=>x.entry_type==='deduction').reduce((n,x)=>n+Math.abs(Number(x.hours)),0);
    $('balanceValue').textContent=balance.toFixed(1).replace(/\.0$/,'');
    $('usedValue').textContent=used.toFixed(1).replace(/\.0$/,'');
    $('pendingValue').textContent=(requests||[]).filter(x=>['pending_supervisor','pending_admin','pending_executive'].includes(x.status)).length;
    $('recentRequests').innerHTML=(requests||[]).slice(0,5).map(r=>formatRequest(r)).join('')||'<p class="muted">目前沒有請假紀錄。</p>';
    const ledgerRows=(ledger||[]).slice().sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
    const ledgerLabel={grant:'年度給假／補入',deduction:'特休扣抵',adjustment:'人工調整',reversal:'扣抵返還'};
    $('ledgerHistory').innerHTML=ledgerRows.map(x=>`<div class="request-row"><div><b>${ledgerLabel[x.entry_type]||x.entry_type}</b><div class="muted">${new Date(x.created_at).toLocaleDateString('zh-TW')}</div></div><div>${Number(x.hours)>0?'+':''}${Number(x.hours)} 小時</div><div class="muted">${esc(x.note||'')}</div><div></div></div>`).join('')||'<p class="muted">尚無特休異動明細。</p>';
  }
  async function loadRequests() {
    const {data,error}=await client.from('leave_requests').select('*').eq('user_id',currentUser.id).order('created_at',{ascending:false});
    if(error){$('historyList').textContent=error.message;return;}
    requestsCache=data||[];
    $('historyList').innerHTML=requestsCache.map(r=>formatRequest(r)+`<div class="muted leave-files" data-leave-files="${r.id}">附件載入中…</div>`).join('')||'<p class="muted">目前沒有請假紀錄。</p>';
    $('historyList').querySelectorAll('[data-cancel]').forEach(b=>b.addEventListener('click',()=>requestCancellation(b.dataset.cancel)));
    loadLeaveAttachmentLinks($('historyList'));
  }
  async function loadApprovals() {
    const isExecutive=['JIN201001','JIN210823'].includes(profile.employee_no);
    const normalStages=isExecutive?['pending_executive']:(profile.role==='admin'?['pending_supervisor','pending_admin']:['pending_supervisor']);
    let query=client.from('leave_requests').select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department,employee_no)').or('status.in.(pending_supervisor,pending_admin,pending_executive),cancellation_status.in.(pending_cancel_supervisor,pending_cancel_admin,pending_cancel_executive)').order('created_at');
    if(profile.role==='department_manager') query=query.eq('department',profile.department);
    const {data,error}=await query;
    if(error){$('approvalList').textContent='讀取失敗：'+error.message;return;}
    requestsCache=(data||[]).filter(r=>{
      const c=r.cancellation_status;
      if(c==='pending_cancel_supervisor') return !isExecutive && (profile.role==='department_manager'||profile.role==='admin');
      if(c==='pending_cancel_admin') return !isExecutive && profile.role==='admin';
      if(c==='pending_cancel_executive') return isExecutive;
      return normalStages.includes(r.status);
    });
    $('approvalList').innerHTML=requestsCache.map(r=>{const cancelling=String(r.cancellation_status||'').startsWith('pending_cancel_');const label=cancelling?({pending_cancel_supervisor:'待主管簽核取消',pending_cancel_admin:'待管理者簽核取消',pending_cancel_executive:'待經營管理層簽核取消'}[r.cancellation_status]):statusText(r.status);return `<div class="request-row"><div><b>${esc(r.employee_profiles?.full_name||'員工')}</b><div class="muted">${esc(r.leave_type)}｜${dateTimeText(r.start_date,r.start_time)} ～ ${dateTimeText(r.end_date,r.end_time)}</div><div class="muted">${esc(cancelling?'取消原因：'+(r.cancellation_reason||''):r.reason||'')}</div><div class="muted leave-files" data-leave-files="${r.id}">附件載入中…</div></div><div>${esc(r.hours)} 小時</div><div><span class="status pending">${label}</span></div><div class="row-actions"><button class="secondary" data-review="${r.id}">檢視／簽核</button></div></div>`;}).join('')||'<p class="muted">目前沒有待簽核案件。</p>';
    $('approvalList').querySelectorAll('[data-review]').forEach(b=>b.addEventListener('click',()=>openReview(b.dataset.review)));
    $('approvalList').querySelectorAll('[data-leave-files]').forEach(el=>loadLeaveAttachmentLinks(el,el.dataset.leaveFiles));
  }

  async function openGeneralApprovalDetail(id){
    const r=generalApprovalCache.find(x=>x.id===id);
    if(!r){alert('找不到簽核資料，請重新整理後再試。');return;}
    const dialog=$('generalApprovalDetailDialog'), body=$('generalApprovalDetailBody');
    body.innerHTML='<p class="muted">正在載入完整簽核表、附件及簽核歷程…</p>';
    $('generalApprovalDetailApprove').classList.toggle('hidden',!canReviewGeneral(r));
    $('generalApprovalDetailReturn').classList.toggle('hidden',!canReviewGeneral(r));
    ['generalApprovalDetailApprove','generalApprovalDetailReturn','generalApprovalDetailPrint'].forEach(x=>$(x).dataset.id=id);
    dialog.showModal();
    const [{data:files,error:fileError},{data:logs,error:logError}]=await Promise.all([
      client.from('general_approval_attachments').select('*').eq('request_id',id).order('created_at'),
      client.from('general_approval_logs').select('*').eq('request_id',id).order('created_at')
    ]);
    if(fileError||logError){body.innerHTML='<p class="message">資料讀取失敗：'+esc(fileError?.message||logError?.message)+'</p>';return;}
    const attachments=await Promise.all((files||[]).map(async f=>{
      const {data,error}=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      return '<li>'+esc(f.file_name)+'（'+(f.file_category==='certificate'?'證照附件':'一般附件')+'）'+(error?'｜無法取得檔案連結':'｜<a target="_blank" rel="noopener" href="'+esc(data.signedUrl)+'">開啟／下載</a>')+'</li>';
    }));
    const history=(logs||[]).map(x=>'<tr><td>'+new Date(x.created_at).toLocaleString('zh-TW')+'</td><td>'+esc(x.actor_name||'')+'</td><td>'+esc(({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'補充後重新送簽'}[x.action]||x.action))+'</td><td>'+esc(x.note||'')+'</td></tr>').join('');
    const status=r.status==='approved'?'已核准結案':r.status==='returned'?'退回補充':'簽核中';
    body.innerHTML='<h3>申請基本資料</h3><table class="detail-table"><tr><th>簽呈單號</th><td>'+esc(r.document_no||'未編號')+'</td><th>申請日期</th><td>'+new Date(r.created_at).toLocaleDateString('zh-TW')+'</td></tr><tr><th>申請人</th><td>'+esc(r.applicant_name||'')+'</td><th>部門</th><td>'+esc(r.department||'')+'</td></tr><tr><th>申請類別</th><td>'+esc(r.category||'')+'</td><th>目前狀態</th><td>'+status+'</td></tr><tr><th>目前簽核階段</th><td colspan="3">'+esc(generalStageLabel[r.current_stage]||r.current_stage)+'</td></tr><tr><th>申請金額</th><td colspan="3">'+(r.amount===null?'—':'+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject||'')+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" style="white-space:pre-wrap">'+esc(r.description||'')+'</td></tr></table><h3>附件及證照</h3><ul>'+(attachments.length?attachments.join(''):'<li>無附件</li>')+'</ul><h3>完整簽核歷程</h3><table class="detail-table"><thead><tr><th>日期時間</th><th>簽核人</th><th>處理動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+(history||'<tr><td colspan="4">尚無簽核歷程</td></tr>')+'</tbody></table>';
  }
  async function loadGeneralApprovalInbox(){
    const target=$('generalApprovalInboxList');
    if(!target)return;
    target.innerHTML='<p class="muted">一般簽核待辦載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').eq('status','pending').order('created_at',{ascending:false});
    if(error){target.textContent='一般簽核待辦讀取失敗：'+error.message;return;}
    const rows=(data||[]).filter(r=>canReviewGeneral(r));
    generalApprovalCache=data||[];
    target.innerHTML=rows.map(r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status pending">待簽核</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div></article>';
    }).join('')||'<p class="muted">目前沒有一般簽核待辦。</p>';
    target.querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    target.querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    target.querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    target.querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
  }

  async function loadLeaveAttachmentLinks(root, requestId=null) {
    const targets=requestId?[root]:Array.from(root.querySelectorAll('[data-leave-files]'));
    for(const target of targets){
      const id=requestId||target.dataset.leaveFiles;
      const {data,error}=await client.from('leave_request_attachments').select('file_name,storage_path').eq('request_id',id).order('created_at');
      if(error){target.textContent='附件讀取失敗';continue;}
      if(!data?.length){target.textContent='附件：無';continue;}
      const links=await Promise.all(data.map(async file=>{
        const {data:signed,error:signError}=await client.storage.from('leave-request-files').createSignedUrl(file.storage_path,3600);
        return signError?esc(file.file_name)+'（無法開啟）':'<a target="_blank" rel="noopener" href="'+esc(signed.signedUrl)+'">'+esc(file.file_name)+'</a>';
      }));
      target.innerHTML='附件：'+links.join('、');
    }
  }

  let allLeaveRecordsCache = [];
  async function loadAllLeaveRecords() {
    if(profile.role!=='admin') { $('allLeaveRecordsList').textContent='僅管理者可查看全公司請假紀錄。'; return; }
    $('allLeaveRecordsList').textContent='載入中…';
    const {data,error}=await client.from('leave_requests')
      .select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department,employee_no)')
      .order('start_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('allLeaveRecordsList').textContent='讀取失敗：'+error.message;return;}
    allLeaveRecordsCache=data||[];
    const departments=[...new Set(allLeaveRecordsCache.map(r=>r.employee_profiles?.department||r.department).filter(Boolean))].sort();
    const dept=$('leaveRecordDepartment');
    const previous=dept.value;
    dept.innerHTML='<option value="">全部部門</option>'+departments.map(d=>'<option value="'+esc(d)+'">'+esc(d)+'</option>').join('');
    if(departments.includes(previous)) dept.value=previous;
    renderAllLeaveRecords();
  }
  function getFilteredLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    return allLeaveRecordsCache.filter(r=>{
      const p=r.employee_profiles||{};
      const name=p.full_name||'', no=p.employee_no||r.employee_no||'', dept=p.department||r.department||'';
      if(from && r.start_date<from) return false;
      if(to && r.start_date>to) return false;
      if(department && dept!==department) return false;
      if(status && r.status!==status) return false;
      if(keyword && ![name,no,dept,r.leave_type,r.reason].some(v=>String(v||'').toLowerCase().includes(keyword))) return false;
      return true;
    });
  }
  function exportLeaveRecordsExcel() {
    if(profile?.role!=='admin'){alert('僅管理者可匯出全公司請假報表。');return;}
    if(!window.XLSX){alert('Excel 元件尚未載入，請重新整理後再試。');return;}
    const rows=getFilteredLeaveRecords();
    const statusLabel=r=>{
      if(String(r.cancellation_status||'').startsWith('pending_cancel_')) return ({pending_cancel_supervisor:'待主管簽核取消',pending_cancel_admin:'待管理者簽核取消',pending_cancel_executive:'待經營管理層簽核取消'}[r.cancellation_status]||r.cancellation_status);
      if(r.cancellation_status==='cancelled') return '已取消';
      if(r.cancellation_status==='cancel_rejected') return '取消未核准';
      return statusText(r.status);
    };
    const data=rows.map(r=>{
      const p=r.employee_profiles||{};
      return {
        '員工編號':p.employee_no||r.employee_no||'',
        '員工姓名':p.full_name||'',
        '部門':p.department||r.department||'',
        '假別':r.leave_type||'',
        '開始日期':r.start_date||'',
        '開始時間':r.start_time||'',
        '結束日期':r.end_date||'',
        '結束時間':r.end_time||'',
        '請假時數':Number(r.hours||0),
        '請假事由':r.reason||'',
        '職務代理人':r.delegate_name||'',
        '簽核狀態':statusLabel(r),
        '主管簽核日期':r.supervisor_reviewed_at||'',
        '管理者簽核日期':r.admin_reviewed_at||'',
        '經營管理層簽核日期':r.executive_reviewed_at||'',
        '申請日期':r.created_at?new Date(r.created_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'',
        '取消申請原因':r.cancellation_reason||''
      };
    });
    const ws=XLSX.utils.json_to_sheet(data);
    ws['!cols']=[{wch:16},{wch:14},{wch:16},{wch:12},{wch:13},{wch:11},{wch:13},{wch:11},{wch:12},{wch:32},{wch:18},{wch:22},{wch:22},{wch:22},{wch:24},{wch:22},{wch:30}];
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,ws,'請假紀錄');
    const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    XLSX.writeFile(wb,'今絢企業_請假報表_'+today+'.xlsx');
  }

  function renderAllLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    const rows=getFilteredLeaveRecords();
    $('allLeaveRecordsCount').textContent='共 '+rows.length+' 筆（全部 '+allLeaveRecordsCache.length+' 筆）';
    $('allLeaveRecordsList').innerHTML=rows.map(r=>{
      const p=r.employee_profiles||{};
      return '<div class="request-row"><div><b>'+esc(p.full_name||'員工')+'（'+esc(p.employee_no||r.employee_no||'')+'）</b><div class="muted">'+esc(p.department||r.department||'')+'｜'+esc(r.leave_type)+'</div><div class="muted">'+dateText(r.start_date)+' ～ '+dateText(r.end_date)+'</div><div class="muted leave-files" data-leave-files="'+r.id+'">附件載入中…</div></div><div>'+esc(r.hours)+' 小時</div><div><span class="status '+statusClass(r.status)+'">'+statusText(r.status)+'</span><div class="muted">'+esc(r.reason||'')+'</div></div><div class="muted">申請：'+(r.created_at?new Date(r.created_at).toLocaleDateString('zh-TW'):'—')+'</div></div>';
    }).join('')||'<p class="muted">沒有符合條件的請假紀錄。</p>';
    loadLeaveAttachmentLinks($('allLeaveRecordsList'));
  }

  async function loadLeaveBalanceStats() {
    $('leaveBalanceList').innerHTML='<p class="muted">統計資料載入中…</p>';
    const {data:people,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,department,is_active')
      .order('department').order('employee_no');
    if(error){$('leaveBalanceList').textContent='讀取員工資料失敗：'+error.message;return;}
    const ids=(people||[]).map(p=>p.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('leaveBalanceList').textContent='讀取特休異動紀錄失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    const active=(people||[]).filter(p=>p.is_active);
    const activeTotal=active.reduce((sum,p)=>sum+(totals[p.user_id]||0),0);
    $('leaveBalanceCount').textContent='在職員工 '+active.length+' 位';
    $('leaveBalanceTotal').textContent=activeTotal.toFixed(1).replace(/\.0$/,'');
    $('leaveBalanceList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">餘額依特休異動紀錄加總，包含年度給假、扣抵、調整及返還。</span><div><label style="display:inline-flex;align-items:center;gap:7px;margin:0 12px 0 0;font-weight:500"><input id="showInactiveLeaveBalances" type="checkbox" style="width:auto" ${includeInactiveLeaveBalances?'checked':''}>顯示停用員工</label><button class="secondary" id="refreshLeaveBalance" type="button">重新統計</button></div></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>目前剩餘特休</th><th>在職狀態</th></tr></thead>
        <tbody>${(people||[]).filter(p=>includeInactiveLeaveBalances||p.is_active).map(p=>`<tr>
          <td>${esc(p.employee_no)}</td><td><b>${esc(p.full_name)}</b></td><td>${esc(p.department||'—')}</td>
          <td><b>${(totals[p.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${p.is_active?'approved':'rejected'}">${p.is_active?'在職':'停用'}</span></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
    $('refreshLeaveBalance').addEventListener('click',loadLeaveBalanceStats);
    $('showInactiveLeaveBalances').addEventListener('change',e=>{includeInactiveLeaveBalances=e.target.checked;loadLeaveBalanceStats();});
  }

  async function loadEmployees() {
    const syncResult=await client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}});
    if(syncResult.error||syncResult.data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',syncResult.error||syncResult.data);
    const {data,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,job_title,department,hire_date,role,is_active')
      .order('department').order('employee_no');
    if(error){$('employeeList').textContent='讀取失敗：'+error.message;return;}
    employeeCache=data||[];
    const ids=employeeCache.map(e=>e.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('employeeList').textContent='讀取特休餘額失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    $('employeeList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">共 ${employeeCache.length} 位員工｜特休餘額依異動紀錄加總</span><button class="primary" id="addEmployeeButton">＋ 新增員工</button></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工</th><th>部門／職稱</th><th>權限</th><th>特休餘額</th><th>狀態</th><th>管理操作</th></tr></thead>
        <tbody>${employeeCache.map(e=>`<tr>
          <td><b>${esc(e.full_name)}</b><small>${esc(e.employee_no)}</small></td>
          <td>${esc(e.department)}<small>${esc(e.job_title||'—')}</small></td>
          <td>${esc(({admin:'管理者',department_manager:'部門主管',employee:'一般員工'})[e.role]||e.role)}</td>
          <td><b>${(totals[e.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${e.is_active?'approved':'rejected'}">${e.is_active?'在職':'停用'}</span></td>
          <td><div class="employee-actions">
            <button class="secondary" data-employee-edit="${e.user_id}">修改</button>
            <button class="secondary" data-employee-balance="${e.user_id}">調整特休</button>
            <button class="secondary" data-employee-reset-password="${e.user_id}">重設密碼</button>
            <button class="${e.is_active?'danger':'secondary'}" data-employee-toggle="${e.user_id}">${e.is_active?'停用':'恢復'}</button>
          </div></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
  }
  const taipeiDate = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const taipeiDateTime = (value) => value ? new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)) : '—';

  async function loadOvertime() {
    const month=$('overtimeMonth').value||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}).slice(0,7);
    $('overtimeMonth').value=month;
    const start=month+'-01';
    const end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    $('overtimeList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('overtime_requests').select('*').gte('overtime_date',start).lt('overtime_date',end).order('overtime_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('overtimeList').textContent='讀取加班紀錄失敗：'+error.message;return;}
    const rows=data||[];
    const approved=rows.filter(x=>x.status==='approved');
    const total=approved.reduce((n,x)=>n+Number(x.hours||0),0);
    const mine=approved.filter(x=>x.user_id===currentUser.id).reduce((n,x)=>n+Number(x.hours||0),0);
    $('overtimeCompanyTotal').textContent=profile.role==='admin'?total.toFixed(1):'—';
    $('overtimeMyTotal').textContent=mine.toFixed(1);
    $('overtimeCount').textContent=rows.length+' 筆';
    const canSeeTeam=profile.role==='admin'||profile.role==='department_manager';
    const employeeTotals={};
    approved.forEach(r=>{
      const key=r.employee_no||r.user_id;
      if(!employeeTotals[key]) employeeTotals[key]={employee_no:r.employee_no||'',name:r.employee_name||'',department:r.department||'',hours:0,count:0};
      employeeTotals[key].hours+=Number(r.hours||0);
      employeeTotals[key].count+=1;
    });
    const summaryRows=Object.values(employeeTotals).sort((x,y)=>y.hours-x.hours);
    $('overtimeEmployeeSummary').innerHTML=canSeeTeam
      ? (summaryRows.length
        ? '<div class="table-wrap"><table><thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>本月核准加班合計</th><th>核准筆數</th></tr></thead><tbody>'+summaryRows.map(x=>'<tr><td>'+esc(x.employee_no)+'</td><td>'+esc(x.name)+'</td><td>'+esc(x.department)+'</td><td><b>'+x.hours.toFixed(2)+' 小時</b></td><td>'+x.count+'</td></tr>').join('')+'</tbody></table></div>'
        : '<p class="muted">本月份尚無已核准的加班紀錄。</p>')
      : '<p class="muted">個人加班合計：'+mine.toFixed(2)+' 小時。</p>';
    $('overtimeList').innerHTML=rows.map(r=>{
      const status={pending_admin:'待管理者核准',approved:'已核准',rejected:'未核准'}[r.status]||r.status;
      const actions=profile.role==='admin'&&r.status==='pending_admin'?'<div class="row-actions"><button class="primary" data-overtime-review="approved" data-id="'+r.id+'">核准</button><button class="danger" data-overtime-review="rejected" data-id="'+r.id+'">不核准</button></div>':'';
      return '<div class="request-row"><div><b>'+esc(r.employee_name)+'｜'+esc(r.employee_no)+'</b><div class="muted">'+esc(r.department)+'｜'+dateText(r.overtime_date)+' '+String(r.start_time).slice(0,5)+'～'+String(r.end_time).slice(0,5)+'</div><div class="muted">'+esc(r.reason)+'</div>'+(r.review_note?'<div class="muted">簽核意見：'+esc(r.review_note)+'</div>':'')+'</div><div><b>'+Number(r.hours).toFixed(2)+' 小時</b></div><div><span class="status '+(r.status==='approved'?'approved':r.status==='rejected'?'rejected':'pending')+'">'+status+'</span></div><div>'+actions+'</div></div>';
    }).join('')||'<p class="muted">本月份尚無加班申請紀錄。</p>';
  }
  $('overtimeForm').addEventListener('submit',async e=>{
    e.preventDefault();
    say('overtimeMessage','送出中…');
    const payload={user_id:currentUser.id,overtime_date:$('overtimeDate').value,start_time:$('overtimeStart').value,end_time:$('overtimeEnd').value,reason:$('overtimeReason').value.trim()};
    if(!payload.overtime_date||!payload.start_time||!payload.end_time||!payload.reason){say('overtimeMessage','請完整填寫加班日期、時間及原因。');return;}
    if(payload.end_time<=payload.start_time){say('overtimeMessage','結束時間必須晚於開始時間；跨日加班請分開申請。');return;}
    const {error}=await client.from('overtime_requests').insert(payload);
    if(error){say('overtimeMessage','送出失敗：'+error.message);return;}
    $('overtimeForm').reset();say('overtimeMessage','加班申請已送出，等待管理者核准。',true);await loadOvertime();
  });
  $('overtimeMonth').addEventListener('change',loadOvertime);
  $('overtimeList').addEventListener('click',async e=>{
    const b=e.target.closest('[data-overtime-review]');
    if(!b)return;
    if(profile.role!=='admin'){alert('僅管理者可以核准加班申請。');return;}
    const note=prompt('簽核意見（可留空）：')||'';
    b.disabled=true;
    const {error}=await client.rpc('review_overtime_request',{p_request_id:b.dataset.id,p_decision:b.dataset.overtimeReview,p_review_note:note});
    if(error){alert('簽核失敗：'+error.message);b.disabled=false;return;}
    await loadOvertime();
  });

  async function loadAttendance() {
    const today=taipeiDate();
    $('attendanceToday').textContent=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'long',day:'numeric',weekday:'long'}).format(new Date());
    $('attendanceMonthFilter').value=$('attendanceMonthFilter').value||today.slice(0,7);
    const month=$('attendanceMonthFilter').value;
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    const {data:mine,error:mineError}=await client.from('attendance_records').select('*').eq('user_id',currentUser.id).gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false});
    if(mineError){$('myAttendanceList').textContent='讀取失敗：'+mineError.message;return;}
    const todayRecord=(mine||[]).find(r=>r.work_date===today);
    $('attendanceStatus').textContent=!todayRecord?'尚未上班打卡':todayRecord.check_out_at?'已完成今日上下班打卡':'已上班打卡，尚未下班';
    $('clockInButton').disabled=!!todayRecord;
    $('clockOutButton').disabled=!todayRecord||!!todayRecord.check_out_at;
    $('myAttendanceList').innerHTML=(mine||[]).map(r=>`<div class="attendance-row"><div><b>${dateText(r.work_date)}</b><small>${r.work_date===today?'今日':''}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`).join('')||'<p class="muted">目前沒有打卡紀錄。</p>';
    const canViewTeam=['admin','department_manager'].includes(profile.role);
    $('attendanceAdminSection').classList.toggle('hidden',!canViewTeam);
    if(canViewTeam) await loadTeamAttendance();
  }
  async function loadTeamAttendance() {
    const month=$('attendanceMonthFilter').value||taipeiDate().slice(0,7);
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    let query=client.from('attendance_records').select('*').gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false}).order('department').order('employee_no');
    if(profile.role==='department_manager') query=query.eq('department',profile.department);
    const [{data:records,error},{data:people, error:peopleError}]=await Promise.all([
      query,
      client.from('employee_profiles').select('user_id,full_name,employee_no,department')
    ]);
    if(error||peopleError){$('attendanceTeamList').textContent='讀取失敗：'+(error||peopleError).message;return;}
    const byId=Object.fromEntries((people||[]).map(p=>[p.user_id,p]));
    $('attendanceTeamList').innerHTML=(records||[]).map(r=>{
      const person=byId[r.user_id]||{};
      return `<div class="attendance-row"><div><b>${esc(person.full_name||r.employee_no)}</b><small>${esc(r.employee_no)}｜${esc(r.department)}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`;
    }).join('')||'<p class="muted">該日期尚無打卡紀錄。</p>';
  }
  function previousTaipeiMonth(){const d=new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Taipei'}));d.setDate(1);d.setMonth(d.getMonth()-1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');}
  function archiveMonthRange(month){const a=month.split('-').map(Number);return {start:month+'-01',end:new Date(Date.UTC(a[0],a[1],1)).toISOString().slice(0,10)};}
  function archiveTaipeiTime(v){return v?new Date(v).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'';}
  async function loadAttendanceArchive(){
    if(profile?.role!=='admin'){goto('overview');return;}
    if(!$('attendanceArchiveMonth').value)$('attendanceArchiveMonth').value=previousTaipeiMonth();
    const month=$('attendanceArchiveMonth').value,range=archiveMonthRange(month);
    const nowMonth=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
    if(month>=nowMonth){say('attendanceArchiveMessage','只能歸檔已結束的月份，請選擇上個月或更早月份。');$('downloadAttendanceArchive').disabled=true;return;}
    $('downloadAttendanceArchive').disabled=true;$('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage','正在整理全體員工出勤資料…');
    const [pr,lr]=await Promise.all([client.from('employee_profiles').select('user_id,employee_no,full_name,department,is_active').eq('is_active',true).order('department').order('employee_no'),client.from('attendance_archive_logs').select('*').order('archive_month',{ascending:false})]);
    if(pr.error||lr.error){say('attendanceArchiveMessage','讀取歸檔資料失敗：'+(pr.error||lr.error).message);return;}
    const records=[];for(let offset=0;;offset+=1000){const r=await client.from('attendance_records').select('*').gte('work_date',range.start).lt('work_date',range.end).order('work_date').order('employee_no').range(offset,offset+999);if(r.error){say('attendanceArchiveMessage','讀取打卡紀錄失敗：'+r.error.message);return;}records.push(...(r.data||[]));if(!r.data||r.data.length<1000)break;}
    const people=pr.data||[],byId=Object.fromEntries(people.map(p=>[p.user_id,p]));
    const rows=records.map(r=>{const p=byId[r.user_id]||{},a=[];if(!r.check_in_at)a.push('缺少上班打卡');if(!r.check_out_at)a.push('缺少下班打卡');return {'員工編號':r.employee_no||p.employee_no||'','員工姓名':p.full_name||'','部門':r.department||p.department||'','出勤日期':r.work_date||'','上班打卡時間':archiveTaipeiTime(r.check_in_at),'下班打卡時間':archiveTaipeiTime(r.check_out_at),'上班GPS緯度':r.check_in_latitude??'','上班GPS經度':r.check_in_longitude??'','上班定位精度(公尺)':r.check_in_accuracy??'','上班距公司距離(公尺)':r.check_in_distance_m??'','下班GPS緯度':r.check_out_latitude??'','下班GPS經度':r.check_out_longitude??'','下班定位精度(公尺)':r.check_out_accuracy??'','下班距公司距離(公尺)':r.check_out_distance_m??'','異常提示':a.join('；')};});
    const sm=new Map(people.map(p=>[p.employee_no,{'員工編號':p.employee_no,'員工姓名':p.full_name,'部門':p.department,'出勤紀錄天數':0,'缺少上班打卡':0,'缺少下班打卡':0,'完整打卡天數':0}]));
    records.forEach(r=>{const p=byId[r.user_id],s=p&&sm.get(p.employee_no);if(!s)return;s['出勤紀錄天數']++;if(!r.check_in_at)s['缺少上班打卡']++;if(!r.check_out_at)s['缺少下班打卡']++;if(r.check_in_at&&r.check_out_at)s['完整打卡天數']++;});
    const done=(lr.data||[]).find(x=>String(x.archive_month).slice(0,7)===month);attendanceArchiveCache={month,rows,summary:[...sm.values()],people,done};attendanceArchiveConfirmed=false;
    $('attendanceArchiveRows').textContent=String(rows.length);$('attendanceArchiveEmployees').textContent=String(people.length);$('attendanceArchiveAnomalies').textContent=String(rows.filter(x=>x['異常提示']).length);$('attendanceArchiveStatus').value=done?'已確認歸檔｜'+archiveTaipeiTime(done.confirmed_at):'尚未確認歸檔';$('downloadAttendanceArchive').disabled=false;
    $('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage',done?'此月份已有歸檔確認紀錄；仍可重新下載備份。':'資料整理完成。請下載 Excel 並確認已存入指定硬碟及資料夾。',true);
    $('attendanceArchiveHistory').innerHTML=(lr.data||[]).map(x=>'<div class="request-row"><div><b>'+esc(String(x.archive_month).slice(0,7))+'</b><small>'+esc(x.file_name)+'</small></div><div>'+Number(x.row_count)+' 筆紀錄</div><div>'+esc(x.confirmed_employee_no)+'</div><div><span class="status approved">已確認</span></div></div>').join('')||'<p class="muted">尚無已確認的歸檔月份。</p>';
  }
  async function downloadAttendanceArchive(){if(!attendanceArchiveCache||!window.XLSX){say('attendanceArchiveMessage','Excel 模組尚未載入或資料尚未整理完成。');return;}const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',wb=XLSX.utils.book_new(),d=XLSX.utils.json_to_sheet(c.rows),s=XLSX.utils.json_to_sheet(c.summary);d['!cols']=[{wch:14},{wch:12},{wch:14},{wch:14},{wch:22},{wch:22},{wch:15},{wch:15},{wch:18},{wch:20},{wch:15},{wch:15},{wch:18},{wch:20},{wch:24}];XLSX.utils.book_append_sheet(wb,d,'每日打卡明細');XLSX.utils.book_append_sheet(wb,s,'員工月統計');try{const bytes=XLSX.write(wb,{bookType:'xlsx',type:'array'}),blob=new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});if(window.showSaveFilePicker){const handle=await window.showSaveFilePicker({suggestedName:name,types:[{description:'Excel 活頁簿',accept:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['.xlsx']}}]});const writable=await handle.createWritable();await writable.write(blob);await writable.close();}else{XLSX.writeFile(wb,name);}attendanceArchiveConfirmed=true;$('confirmAttendanceArchive').disabled=!!c.done;say('attendanceArchiveMessage',window.showSaveFilePicker?'檔案已儲存。請確認位置無誤後，再按「我已儲存檔案，確認完成歸檔」。':'已啟動 Excel 下載。請在瀏覽器下載設定中選擇儲存位置，確認檔案已存妥後再按「我已儲存檔案，確認完成歸檔」。',true);}catch(e){if(e&&e.name==='AbortError'){say('attendanceArchiveMessage','您已取消儲存，尚未完成下載或歸檔。');return;}say('attendanceArchiveMessage','Excel 儲存失敗：'+(e.message||e));}}
  async function confirmAttendanceArchive(){if(!attendanceArchiveCache||!attendanceArchiveConfirmed){say('attendanceArchiveMessage','請先下載 Excel，並確認檔案已儲存完成。');return;}if(attendanceArchiveCache.done){say('attendanceArchiveMessage','此月份已經確認歸檔，不需重複登記。',true);return;}if(!confirm('請再次確認 Excel 檔案已儲存至指定硬碟及資料夾。確認後將登記本月份已完成歸檔。'))return;const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',r=await client.from('attendance_archive_logs').insert({archive_month:c.month+'-01',file_name:name,row_count:c.rows.length,employee_count:c.people.length,confirmed_by:currentUser.id,confirmed_employee_no:profile.employee_no});if(r.error){say('attendanceArchiveMessage','歸檔確認登記失敗：'+r.error.message);return;}say('attendanceArchiveMessage','已完成本月份歸檔確認。系統只記錄確認資訊，不會刪除原始打卡資料。',true);await loadAttendanceArchive();}
  function getPunchLocation() {
    return new Promise((resolve,reject)=>{
      if(!navigator.geolocation){reject(new Error('此裝置或瀏覽器不支援 GPS 定位，無法打卡。'));return;}
      navigator.geolocation.getCurrentPosition(
        position=>{
          const {latitude,longitude,accuracy}=position.coords;
          if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||!Number.isFinite(accuracy)){
            reject(new Error('無法取得有效 GPS 座標，請確認定位功能後重試。'));return;
          }
          resolve({p_latitude:latitude,p_longitude:longitude,p_accuracy:accuracy});
        },
        error=>{
          const messages={
            1:'您尚未允許定位權限，請在瀏覽器設定允許此網站使用位置後再打卡。',
            2:'目前無法取得 GPS 位置，請確認裝置定位已開啟並移至訊號較佳處。',
            3:'GPS 定位逾時，請稍後重試。'
          };
          reject(new Error(messages[error.code]||'GPS 定位失敗，無法打卡。'));
        },
        {enableHighAccuracy:true,timeout:20000,maximumAge:0}
      );
    });
  }
  async function clockAction(action) {
    const button=$(action==='clock_in'?'clockInButton':'clockOutButton');
    button.disabled=true;
    try {
      const location=await getPunchLocation();
      const {error}=await client.rpc(action,location);
      if(error) throw error;
      alert(action==='clock_in'?'上班打卡成功。':'下班打卡成功。');
    } catch(error) {
      alert('打卡失敗：'+(error.message||'請確認定位權限及公司打卡範圍。'));
    } finally {
      await loadAttendance();
    }
  }
  $('clockInButton').addEventListener('click',()=>clockAction('clock_in'));
  $('clockOutButton').addEventListener('click',()=>clockAction('clock_out'));
  $('attendanceRefreshButton').addEventListener('click',loadTeamAttendance);
  $('attendanceMonthFilter').addEventListener('change',loadAttendance);
  function openEmployeeEdit(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('employeeEditUserId').value=e.user_id;
    $('employeeEditNo').value=e.employee_no;
    $('employeeEditName').value=e.full_name;
    $('employeeEditTitle').value=e.job_title||'';
    $('employeeEditDepartment').value=e.department;
    $('employeeEditHireDate').value=e.hire_date||'';
    $('employeeEditRole').value=e.role;
    $('employeeEditMessage').textContent='';
    $('employeeEditDialog').showModal();
  }
  function openEmployeeBalance(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('balanceEmployeeId').value=e.user_id;
    $('balanceEmployeeName').textContent=e.full_name+'（'+e.employee_no+'）';
    $('balanceHours').value='';
    $('balanceNote').value='';
    $('balanceMessage').textContent='';
    $('employeeBalanceDialog').showModal();
  }
  async function saveEmployeeEdit(ev) {
    ev.preventDefault();
    const id=$('employeeEditUserId').value;
    const payload={full_name:$('employeeEditName').value.trim(),job_title:$('employeeEditTitle').value.trim(),
      department:$('employeeEditDepartment').value.trim(),hire_date:$('employeeEditHireDate').value||null,
      role:$('employeeEditRole').value,updated_at:new Date().toISOString()};
    if(!payload.full_name||!payload.department){say('employeeEditMessage','姓名及部門不可空白。');return;}
    if(id===currentUser.id && (!profile.is_active || payload.role!=='admin')){say('employeeEditMessage','不可停用自己或移除自己的管理者權限。');return;}
    const {error}=await client.from('employee_profiles').update(payload).eq('user_id',id);
    if(error){say('employeeEditMessage','儲存失敗：'+error.message);return;}
    $('employeeEditDialog').close(); await loadEmployees();
    if(id===currentUser.id){await loadProfile();}
  }
  async function saveEmployeeBalance(ev) {
    ev.preventDefault();
    const id=$('balanceEmployeeId').value, hours=Number($('balanceHours').value), note=$('balanceNote').value.trim();
    if(!Number.isFinite(hours)||hours===0||!note){say('balanceMessage','請輸入非 0 時數及異動原因。');return;}
    const {error}=await client.rpc('adjust_employee_leave_balance',{p_employee_user_id:id,p_hours:hours,p_note:note});
    if(error){say('balanceMessage','調整失敗：'+error.message);return;}
    $('employeeBalanceDialog').close(); await loadEmployees();
  }
  async function toggleEmployee(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    if(id===currentUser.id){alert('為避免管理者將自己停用，不能在此操作自己的帳號。');return;}
    const action=e.is_active?'停用':'恢復';
    if(!confirm(`確定要${action}「${e.full_name}」嗎？`))return;
    const {data,error}=await client.functions.invoke('manage-employee-status',{body:{user_id:id,active:!e.is_active}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try{const response=error.context;if(response&&typeof response.clone==='function'){const body=await response.clone().json();detail=body?.error||detail;}}catch(_){}
      alert(action+'失敗：'+detail);
      await loadEmployees();
      return;
    }
    if(data?.success!==true){alert(action+'失敗：'+(data?.error||'伺服器未確認操作結果'));return;}
    alert('已'+action+'「'+e.full_name+'」的帳號。'+(!e.is_active?'該員工必須重新登入才能使用系統。':''));
    await loadEmployees();
  }
  $('employeeList').addEventListener('click',e=>{
    if(e.target.closest('#addEmployeeButton')) { openAddEmployee(); return; }
    const edit=e.target.closest('[data-employee-edit]');
    const balance=e.target.closest('[data-employee-balance]');
    const toggle=e.target.closest('[data-employee-toggle]');
    const reset=e.target.closest('[data-employee-reset-password]');
    if(edit)openEmployeeEdit(edit.dataset.employeeEdit);
    if(balance)openEmployeeBalance(balance.dataset.employeeBalance);
    if(toggle)toggleEmployee(toggle.dataset.employeeToggle);
    if(reset)resetEmployeePassword(reset.dataset.employeeResetPassword);
  });
  async function resetEmployeePassword(id) {
    const employee=employeeCache.find(x=>x.user_id===id); if(!employee)return;
    if(id===currentUser.id){alert('不能透過此功能重設自己的密碼。');return;}
    if(!confirm('確定將「'+employee.full_name+'」的初始密碼重設為員工編號「'+employee.employee_no+'」嗎？重設後首次登入會要求修改密碼。'))return;
    const {data,error}=await client.functions.invoke('reset-employee-password',{body:{user_id:id}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try {
        const response=error.context;
        if(response && typeof response.clone==='function'){
          const body=await response.clone().json();
          detail=body?.error ? body.error+(body.reason?'\n原因：'+body.reason:'')+(body.role?'\n目前權限：'+body.role:'')+(body.is_active!==undefined?'\n帳號啟用狀態：'+body.is_active:'') : JSON.stringify(body);
        }
      } catch {}
      alert('密碼重設失敗：\n'+detail);
      return;
    }
    const confirmedName=data?.fullName||data?.full_name||employee.full_name;
    const confirmedNo=data?.employeeNo||data?.employee_no||employee.employee_no;
    if(data?.success!==true){alert('密碼重設尚未完成，請勿交付初始密碼。\n'+(data?.error||'請稍後再試'));return;}
    alert('密碼已成功重設。\n員工：'+confirmedName+'\n登入帳號：'+confirmedNo.toLowerCase()+'@jinshiuan.local\n初始密碼：'+confirmedNo+'\n請員工首次登入後立即修改密碼。');
  }
  function openAddEmployee() {
    $('addEmployeeForm').reset();
    $('newEmployeeLeave').value='0';
    $('addEmployeeMessage').textContent='';
    $('addEmployeeDialog').showModal();
  }
  async function saveNewEmployee(ev) {
    ev.preventDefault();
    const payload={
      employee_no:$('newEmployeeNo').value.trim().toUpperCase(),
      full_name:$('newEmployeeName').value.trim(),
      job_title:$('newEmployeeTitle').value.trim(),
      department:$('newEmployeeDepartment').value.trim(),
      hire_date:$('newEmployeeHireDate').value||null,
      role:$('newEmployeeRole').value,
      initial_leave_hours:Number($('newEmployeeLeave').value||0)
    };
    if(!/^[A-Z0-9-]{4,30}$/.test(payload.employee_no)){say('addEmployeeMessage','員工編號請使用 4～30 位英文字母、數字或連字號。');return;}
    if(!payload.full_name||!payload.department){say('addEmployeeMessage','姓名及部門不可空白。');return;}
    if(!Number.isFinite(payload.initial_leave_hours)||payload.initial_leave_hours<0){say('addEmployeeMessage','初始特休時數不可小於 0。');return;}
    const button=$('saveNewEmployee');
    button.disabled=true; button.textContent='建立中…';
    const {data,error}=await client.functions.invoke('create-employee',{body:payload});
    button.disabled=false; button.textContent='建立員工帳號';
    if(error){say('addEmployeeMessage','建立失敗：'+(data?.error||error.message));return;}
    $('addEmployeeDialog').close();
    alert('員工建立成功！\n登入帳號：'+data.account+'\n初始密碼：'+data.initialPassword+'\n請妥善交付員工，首次登入必須修改密碼。');
    await loadEmployees();
  }
  $('employeeEditForm').addEventListener('submit',saveEmployeeEdit);
  $('addEmployeeForm').addEventListener('submit',saveNewEmployee);
  $('cancelAddEmployee').addEventListener('click',()=>$('addEmployeeDialog').close());
  $('employeeBalanceForm').addEventListener('submit',saveEmployeeBalance);
  $('cancelEmployeeEdit').addEventListener('click',()=>$('employeeEditDialog').close());
  $('cancelEmployeeBalance').addEventListener('click',()=>$('employeeBalanceDialog').close());
  let reviewingCancellation=false;
  async function requestCancellation(id) {
    const reason=prompt('請填寫取消原因：');
    if(reason===null) return;
    if(!reason.trim()){alert('請填寫取消原因。');return;}
    const {error}=await client.rpc('request_leave_cancellation',{p_request_id:id,p_reason:reason.trim()});
    if(error){alert('取消申請失敗：'+error.message);return;}
    await loadRequests();
    await loadOverview();
    alert('取消申請已送出。尚未核准的假單會直接取消；已核准假單將依原簽核流程審核。');
  }
  async function openReview(id) {
    const {data,error}=await client.from('leave_requests').select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department)').eq('id',id).single();
    if(error){alert(error.message);return;}
    reviewingCancellation=String(data.cancellation_status||'').startsWith('pending_cancel_');
    reviewStage=data.status;
    $('reviewRequestId').value=id;
    $('reviewTitle').textContent=(data.employee_profiles?.full_name||'員工')+'｜'+data.leave_type+'｜'+data.hours+' 小時'+(reviewingCancellation?'｜取消申請':'');
    $('reviewNote').value='';
    const attachmentBox=$('reviewLeaveAttachments');
    if(attachmentBox){attachmentBox.innerHTML='<span class="muted">附件載入中…</span>';loadLeaveAttachmentLinks(attachmentBox,id);}
    $('reviewDialog').showModal();
  }
  async function submitReview(decision) {
    const id=$('reviewRequestId').value;
    const rpcName=reviewingCancellation?'review_leave_cancellation':'review_leave_request';
    const {error}=await client.rpc(rpcName,{p_request_id:id,p_decision:decision,p_review_note:$('reviewNote').value||''});
    if(error){say('reviewMessage','處理失敗：'+error.message);return;}
    $('reviewDialog').close();
    await loadApprovals();
    await loadOverview();
  }

  let generalApprovalCache=[];
  const generalStageLabel={supervisor:'部門主管簽核',admin:'管理者簽核',executive:'經營管理簽核',applicant:'待申請人補充',completed:'已結案'};
  function isGeneralSupervisor(r){return (profile.role==='department_manager'&&profile.department===r.department)||(profile.role==='admin'&&r.department==='業務部'&&!['JIN201001','JIN210823'].includes(profile.employee_no));}
  function canReviewGeneral(r){
    if(r.status!=='pending') return false;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    if(r.current_stage==='executive') return ['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  function canResubmitGeneral(r){
    if(r.status!=='returned') return false;
    if(r.current_stage==='applicant') return r.applicant_user_id===currentUser.id;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  async function loadGeneralApprovalNumbers(){
    const select=$('generalApprovalNo');
    const previous=select.value;
    select.innerHTML='<option value="">請選擇簽呈單號</option>';
    const {data:usedData,error}=await client.rpc('get_used_general_approval_numbers');
    if(error){select.innerHTML='<option value="">單號載入失敗：'+esc(error.message)+'</option>';return;}
    const used=new Set(usedData||[]);
    for(let n=1;n<=9999;n++){
      const no='JIS-2027'+String(n).padStart(4,'0');
      const option=document.createElement('option');
      option.value=no;
      option.textContent=used.has(no)?no+'（已使用）':no;
      if(used.has(no)){option.disabled=true;option.style.backgroundColor='#111';option.style.color='#fff';}
      select.appendChild(option);
    }
    if(previous&&!used.has(previous))select.value=previous;
  }
  async function loadGeneralApprovals(){
    await loadGeneralApprovalNumbers();
    $('generalApprovalDate').value=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    $('generalApprovalApplicant').value=profile.full_name;
    $('generalApprovalDepartment').value=profile.department;
    $('generalApprovalList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').order('created_at',{ascending:false});
    if(error){$('generalApprovalList').textContent='讀取失敗：'+error.message;return;}
    generalApprovalCache=data||[];
    const completed=generalApprovalCache.filter(r=>r.status==='approved');
    const own=generalApprovalCache.filter(r=>r.applicant_user_id===currentUser.id&&r.status!=='approved');
    const inbox=generalApprovalCache.filter(r=>r.applicant_user_id!==currentUser.id&&(canReviewGeneral(r)||canResubmitGeneral(r)));
    const renderCard=r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      const status=r.status==='approved'?'已核准結案':r.status==='returned'?'已退回補充':'簽核中';
      const buttons=canReviewGeneral(r)?'<div class="row-actions"><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div>':'';
      const resubmit=canResubmitGeneral(r)?'<label>補充內容<textarea id="general-resubmit-'+r.id+'" rows="3">'+esc(r.description)+'</textarea></label><button class="primary" data-general-resubmit="'+r.id+'">補充後重新送簽</button>':'';
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status '+(r.status==='approved'?'approved':'pending')+'">'+status+'</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div data-general-files="'+r.id+'">附件載入中…</div><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button></div>'+buttons+resubmit+'<details style="margin-top:10px"><summary>查看簽核歷程</summary><div class="muted" data-general-logs="'+r.id+'">載入中…</div></details></article>';
    };
    $('generalApprovalList').innerHTML='<h3>待我簽核（'+inbox.length+'）</h3>'+(inbox.map(renderCard).join('')||'<p class="muted">目前沒有待簽核案件。</p>')+'<hr><h3>我的申請（'+own.length+'）</h3>'+(own.map(renderCard).join('')||'<p class="muted">尚無申請紀錄。</p>')+'<hr><h3>已完成簽核紀錄（'+completed.length+'）</h3><p class="muted">以下為目前帳號依系統權限可查閱的已核准結案案件；可開啟簽核歷程或列印完整簽核單。</p>'+(completed.map(renderCard).join('')||'<p class="muted">目前尚無已完成簽核紀錄。</p>');
    $('generalApprovalList').querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    $('generalApprovalList').querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    $('generalApprovalList').querySelectorAll('[data-general-files]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_attachments').select('*').eq('request_id',el.dataset.generalFiles).eq('file_category','general').order('created_at');
      if(error){el.textContent='附件讀取失敗：'+error.message;return;}
      if(!data?.length){el.innerHTML='<span class="muted">無附件</span>';return;}
      const links=await Promise.all(data.map(async file=>{
        const signed=await client.storage.from('general-approval-files').createSignedUrl(file.storage_path,3600);
        return signed.error?'<span>'+esc(file.file_name)+'（無法開啟）</span>':'<a target="_blank" rel="noopener" href="'+signed.data.signedUrl+'">'+esc(file.file_name)+'</a>';
      }));
      el.innerHTML='<div class="muted">附件：'+links.join('、')+'</div>';
    });
    $('generalApprovalList').querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    $('generalApprovalList').querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
    $('generalApprovalList').querySelectorAll('[data-general-resubmit]').forEach(b=>b.addEventListener('click',()=>resubmitGeneralApproval(b.dataset.generalResubmit)));
    $('generalApprovalList').querySelectorAll('[data-general-logs]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_logs').select('*').eq('request_id',el.dataset.generalLogs).order('created_at');
      el.textContent=error?'歷程讀取失敗：'+error.message:(data||[]).map(x=>new Date(x.created_at).toLocaleString('zh-TW')+'｜'+x.actor_name+'｜'+({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'重新送簽'}[x.action]||x.action)+'｜'+(x.note||'')).join('\n')||'尚無歷程';
      el.style.whiteSpace='pre-wrap';
    });
  }
  async function printGeneralApproval(id){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    win.document.write('<p style="font-family:sans-serif;padding:24px">正在整理簽核單…</p>');
    const r=generalApprovalCache.find(x=>x.id===id);
    if(!r){win.close();alert('找不到申請資料，請重新整理。');return;}
    const [{data:logs,error:logError},{data:files,error:fileError}]=await Promise.all([
      client.from('general_approval_logs').select('*').eq('request_id',id).order('created_at'),
      client.from('general_approval_attachments').select('*').eq('request_id',id).eq('file_category','general').order('created_at')
    ]);
    if(logError||fileError){win.document.body.innerHTML='<p>讀取列印資料失敗：'+esc(logError?.message||fileError?.message)+'</p>';return;}
    const fileLinks=await Promise.all((files||[]).map(async f=>{
      const {data,error}=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      return '<li>'+esc(f.file_name)+(error?'（無法取得檔案連結）':' — <a href="'+data.signedUrl+'">開啟附件</a>')+'</li>';
    }));
    const logRows=(logs||[]).map(x=>'<tr><td>'+new Date(x.created_at).toLocaleString('zh-TW')+'</td><td>'+esc(x.actor_name)+'</td><td>'+esc(({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'補充後重新送簽'}[x.action]||x.action))+'</td><td>'+esc(x.note||'')+'</td></tr>').join('');
    const status=r.status==='approved'?'已核准結案':r.status==='returned'?'退回補充':'簽核中';
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>一般簽核單 - '+esc(r.subject)+'</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:8px;text-align:left;vertical-align:top}th{width:18%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:80px}.muted{color:#555}@media print{body{margin:12mm}a{color:#000;text-decoration:none}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單</h1><table><tr><th>簽呈單號</th><td>'+esc(r.document_no||'未編號')+'</td><th>申請日期</th><td>'+new Date(r.created_at).toLocaleDateString('zh-TW')+'</td><th>目前狀態</th><td>'+status+'</td></tr><tr><th>申請人</th><td>'+esc(r.applicant_name)+'</td><th>部門</th><td>'+esc(r.department)+'</td></tr><tr><th>申請類別</th><td>'+esc(r.category)+'</td><th>申請金額</th><td>'+(r.amount===null?'—':'+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject)+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(r.description)+'</td></tr></table><h3>附件清單</h3><ul>'+((fileLinks.length?fileLinks.join(''):'<li>無附件</li>'))+'</ul><h3>簽核歷程及意見</h3><table><thead><tr><th>日期時間</th><th>簽核人</th><th>動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+logRows+'</tbody></table><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\/script></html>');
    win.document.close();
  }

  let certificateArchiveRows=[];
  let standaloneCertificateRows=[];
  function renderCertificateArchive(){
    const q=($('certificateArchiveSearch').value||'').trim().toLowerCase();
    const rows=certificateArchiveRows.filter(x=>[x.file_name,x.document_no,x.applicant_name,x.department,x.subject].some(v=>String(v||'').toLowerCase().includes(q)));
    $('certificateArchiveList').innerHTML='<p class="muted">共 '+rows.length+' 份簽呈附帶證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">'+esc(x.document_no||'未編號')+'｜'+esc(x.applicant_name||'')+'｜'+esc(x.department||'')+'</div><div>'+esc(x.subject||'')+'｜上傳時間：'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載證照</a></div></article>').join('')||'<p class="muted">目前沒有簽呈附帶證照。</p>';
  }
  function renderStandaloneCertificates(){
    const q=($('standaloneCertificateSearch').value||'').trim().toLowerCase();
    const rows=standaloneCertificateRows.filter(x=>[x.file_name,x.uploader_name,x.uploader_employee_no,x.note].some(v=>String(v||'').toLowerCase().includes(q)));
    $('standaloneCertificateList').innerHTML='<p class="muted">共 '+rows.length+' 份獨立歸檔證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">上傳人：'+esc(x.uploader_name)+'（'+esc(x.uploader_employee_no)+'）｜'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div>'+esc(x.note||'無備註')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載</a><button class="danger" type="button" data-delete-certificate="'+x.id+'">刪除</button></div></article>').join('')||'<p class="muted">目前沒有獨立歸檔證照。</p>';
    $('standaloneCertificateList').querySelectorAll('[data-delete-certificate]').forEach(b=>b.addEventListener('click',()=>deleteStandaloneCertificate(b.dataset.deleteCertificate)));
  }
  async function loadCertificateArchive(){
    if(!(profile.role==='admin'||['JIN201001','JIN210823'].includes(profile.employee_no)))return;
    $('certificateArchiveList').innerHTML='<p class="muted">簽呈證照載入中…</p>';
    $('standaloneCertificateList').innerHTML='<p class="muted">獨立證照載入中…</p>';
    const [linked,standalone]=await Promise.all([
      client.from('general_approval_attachments').select('id,request_id,file_name,storage_path,created_at').eq('file_category','certificate').order('created_at',{ascending:false}),
      client.from('certificate_archive').select('*').order('created_at',{ascending:false})
    ]);
    if(linked.error){$('certificateArchiveList').textContent='簽呈證照讀取失敗：'+linked.error.message;return;}
    if(standalone.error){$('standaloneCertificateList').textContent='獨立證照讀取失敗：'+standalone.error.message;return;}
    const ids=[...new Set((linked.data||[]).map(x=>x.request_id))];
    let requests=[];
    if(ids.length){
      const result=await client.from('general_approvals').select('id,document_no,applicant_name,department,subject').in('id',ids);
      if(result.error){$('certificateArchiveList').textContent='簽呈資料讀取失敗：'+result.error.message;return;}
      requests=result.data||[];
    }
    const byId=new Map(requests.map(x=>[x.id,x]));
    certificateArchiveRows=[];
    for(const f of (linked.data||[])){
      const signed=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)certificateArchiveRows.push({...f,...(byId.get(f.request_id)||{}),signed_url:signed.data.signedUrl});
    }
    standaloneCertificateRows=[];
    for(const f of (standalone.data||[])){
      const signed=await client.storage.from('certificate-archive-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)standaloneCertificateRows.push({...f,signed_url:signed.data.signedUrl});
    }
    renderCertificateArchive();
    renderStandaloneCertificates();
  }
  async function uploadStandaloneCertificates(event){
    event.preventDefault();
    const files=[...$('standaloneCertificateFiles').files];
    const allowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(!files.length){say('standaloneCertificateMessage','請先選擇證照檔案。');return;}
    if(files.some(f=>!allowed.test(f.name))){say('standaloneCertificateMessage','僅支援 PDF 或圖片格式。');return;}
    if(files.some(f=>f.size>10*1024*1024)){say('standaloneCertificateMessage','單一檔案不可超過 10MB。');return;}
    say('standaloneCertificateMessage','正在上傳…');
    const errors=[];
    for(const file of files){
      const extension=(file.name.match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase()||'bin';
      const path=currentUser.id+'/'+crypto.randomUUID()+'.'+extension;
      const uploaded=await client.storage.from('certificate-archive-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){errors.push(file.name+'：'+uploaded.error.message);continue;}
      const saved=await client.from('certificate_archive').insert({uploader_user_id:currentUser.id,uploader_employee_no:profile.employee_no,uploader_name:profile.full_name,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,note:$('standaloneCertificateNote').value.trim()||null});
      if(saved.error){errors.push(file.name+'：資料登錄失敗 '+saved.error.message);await client.storage.from('certificate-archive-files').remove([path]);}
    }
    $('standaloneCertificateForm').reset();
    say('standaloneCertificateMessage',errors.length?'部分上傳失敗：'+errors.join('；'):'證照已上傳並歸檔。');
    await loadCertificateArchive();
  }
  async function deleteStandaloneCertificate(id){
    if(!confirm('確定刪除此筆獨立證照歸檔？'))return;
    const row=standaloneCertificateRows.find(x=>x.id===id);
    if(!row)return;
    const removed=await client.storage.from('certificate-archive-files').remove([row.storage_path]);
    if(removed.error){alert('檔案刪除失敗：'+removed.error.message);return;}
    const deleted=await client.from('certificate_archive').delete().eq('id',id);
    if(deleted.error){alert('資料刪除失敗：'+deleted.error.message);return;}
    await loadCertificateArchive();
  }

  async function reviewGeneralApproval(id,decision){
    const note=prompt(decision==='approved'?'請填寫簽核意見：':'請填寫退回原因及補充說明：');
    if(note===null)return;
    if(!note.trim()){alert('請填寫簽核意見／退回原因。');return;}
    const {error}=await client.rpc('review_general_approval',{p_request_id:id,p_decision:decision,p_note:note.trim()});
    if(error){alert('簽核處理失敗：'+error.message);return;}
    $('generalApprovalDetailDialog').close();\n    await Promise.all([loadGeneralApprovals(),loadGeneralApprovalInbox()]);alert(decision==='approved'?'已完成本階段簽核。':'已退回上一階段，並保留退回說明。');
  }
  async function resubmitGeneralApproval(id){
    const desc=$('general-resubmit-'+id).value.trim();
    if(!desc){alert('請補充申請內容後再重新送出。');return;}
    const {error}=await client.rpc('resubmit_general_approval',{p_request_id:id,p_description:desc});
    if(error){alert('重新送簽失敗：'+error.message);return;}
    await loadGeneralApprovals();alert('已補充並送往下一簽核階段。');
  }
  function printGeneralApprovalDraft(){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    const value=id=>$(id).value||'';
    const amount=value('generalApprovalAmount');
    const taxType=value('generalApprovalTaxType');
    const amountText=amount?'[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amountText)+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo,p_tax_type:$('generalApprovalTaxType').value});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(amount).toLocaleString('zh-TW')+'元整（'+taxType+'）':'—';
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amount?Number(amount).toLocaleString('zh-TW')+' 元':'—')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(r.amount).toLocaleString('zh-TW')+'元整（'+esc(r.tax_type||'未註明')+'）')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject||'')+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" style="white-space:pre-wrap">'+esc(r.description||'')+'</td></tr></table><h3>附件及證照</h3><ul>'+(attachments.length?attachments.join(''):'<li>無附件</li>')+'</ul><h3>完整簽核歷程</h3><table class="detail-table"><thead><tr><th>日期時間</th><th>簽核人</th><th>處理動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+(history||'<tr><td colspan="4">尚無簽核歷程</td></tr>')+'</tbody></table>';
  }
  async function loadGeneralApprovalInbox(){
    const target=$('generalApprovalInboxList');
    if(!target)return;
    target.innerHTML='<p class="muted">一般簽核待辦載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').eq('status','pending').order('created_at',{ascending:false});
    if(error){target.textContent='一般簽核待辦讀取失敗：'+error.message;return;}
    const rows=(data||[]).filter(r=>canReviewGeneral(r));
    generalApprovalCache=data||[];
    target.innerHTML=rows.map(r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status pending">待簽核</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div></article>';
    }).join('')||'<p class="muted">目前沒有一般簽核待辦。</p>';
    target.querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    target.querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    target.querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    target.querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
  }

  async function loadLeaveAttachmentLinks(root, requestId=null) {
    const targets=requestId?[root]:Array.from(root.querySelectorAll('[data-leave-files]'));
    for(const target of targets){
      const id=requestId||target.dataset.leaveFiles;
      const {data,error}=await client.from('leave_request_attachments').select('file_name,storage_path').eq('request_id',id).order('created_at');
      if(error){target.textContent='附件讀取失敗';continue;}
      if(!data?.length){target.textContent='附件：無';continue;}
      const links=await Promise.all(data.map(async file=>{
        const {data:signed,error:signError}=await client.storage.from('leave-request-files').createSignedUrl(file.storage_path,3600);
        return signError?esc(file.file_name)+'（無法開啟）':'<a target="_blank" rel="noopener" href="'+esc(signed.signedUrl)+'">'+esc(file.file_name)+'</a>';
      }));
      target.innerHTML='附件：'+links.join('、');
    }
  }

  let allLeaveRecordsCache = [];
  async function loadAllLeaveRecords() {
    if(profile.role!=='admin') { $('allLeaveRecordsList').textContent='僅管理者可查看全公司請假紀錄。'; return; }
    $('allLeaveRecordsList').textContent='載入中…';
    const {data,error}=await client.from('leave_requests')
      .select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department,employee_no)')
      .order('start_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('allLeaveRecordsList').textContent='讀取失敗：'+error.message;return;}
    allLeaveRecordsCache=data||[];
    const departments=[...new Set(allLeaveRecordsCache.map(r=>r.employee_profiles?.department||r.department).filter(Boolean))].sort();
    const dept=$('leaveRecordDepartment');
    const previous=dept.value;
    dept.innerHTML='<option value="">全部部門</option>'+departments.map(d=>'<option value="'+esc(d)+'">'+esc(d)+'</option>').join('');
    if(departments.includes(previous)) dept.value=previous;
    renderAllLeaveRecords();
  }
  function getFilteredLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    return allLeaveRecordsCache.filter(r=>{
      const p=r.employee_profiles||{};
      const name=p.full_name||'', no=p.employee_no||r.employee_no||'', dept=p.department||r.department||'';
      if(from && r.start_date<from) return false;
      if(to && r.start_date>to) return false;
      if(department && dept!==department) return false;
      if(status && r.status!==status) return false;
      if(keyword && ![name,no,dept,r.leave_type,r.reason].some(v=>String(v||'').toLowerCase().includes(keyword))) return false;
      return true;
    });
  }
  function exportLeaveRecordsExcel() {
    if(profile?.role!=='admin'){alert('僅管理者可匯出全公司請假報表。');return;}
    if(!window.XLSX){alert('Excel 元件尚未載入，請重新整理後再試。');return;}
    const rows=getFilteredLeaveRecords();
    const statusLabel=r=>{
      if(String(r.cancellation_status||'').startsWith('pending_cancel_')) return ({pending_cancel_supervisor:'待主管簽核取消',pending_cancel_admin:'待管理者簽核取消',pending_cancel_executive:'待經營管理層簽核取消'}[r.cancellation_status]||r.cancellation_status);
      if(r.cancellation_status==='cancelled') return '已取消';
      if(r.cancellation_status==='cancel_rejected') return '取消未核准';
      return statusText(r.status);
    };
    const data=rows.map(r=>{
      const p=r.employee_profiles||{};
      return {
        '員工編號':p.employee_no||r.employee_no||'',
        '員工姓名':p.full_name||'',
        '部門':p.department||r.department||'',
        '假別':r.leave_type||'',
        '開始日期':r.start_date||'',
        '開始時間':r.start_time||'',
        '結束日期':r.end_date||'',
        '結束時間':r.end_time||'',
        '請假時數':Number(r.hours||0),
        '請假事由':r.reason||'',
        '職務代理人':r.delegate_name||'',
        '簽核狀態':statusLabel(r),
        '主管簽核日期':r.supervisor_reviewed_at||'',
        '管理者簽核日期':r.admin_reviewed_at||'',
        '經營管理層簽核日期':r.executive_reviewed_at||'',
        '申請日期':r.created_at?new Date(r.created_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'',
        '取消申請原因':r.cancellation_reason||''
      };
    });
    const ws=XLSX.utils.json_to_sheet(data);
    ws['!cols']=[{wch:16},{wch:14},{wch:16},{wch:12},{wch:13},{wch:11},{wch:13},{wch:11},{wch:12},{wch:32},{wch:18},{wch:22},{wch:22},{wch:22},{wch:24},{wch:22},{wch:30}];
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,ws,'請假紀錄');
    const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    XLSX.writeFile(wb,'今絢企業_請假報表_'+today+'.xlsx');
  }

  function renderAllLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    const rows=getFilteredLeaveRecords();
    $('allLeaveRecordsCount').textContent='共 '+rows.length+' 筆（全部 '+allLeaveRecordsCache.length+' 筆）';
    $('allLeaveRecordsList').innerHTML=rows.map(r=>{
      const p=r.employee_profiles||{};
      return '<div class="request-row"><div><b>'+esc(p.full_name||'員工')+'（'+esc(p.employee_no||r.employee_no||'')+'）</b><div class="muted">'+esc(p.department||r.department||'')+'｜'+esc(r.leave_type)+'</div><div class="muted">'+dateText(r.start_date)+' ～ '+dateText(r.end_date)+'</div><div class="muted leave-files" data-leave-files="'+r.id+'">附件載入中…</div></div><div>'+esc(r.hours)+' 小時</div><div><span class="status '+statusClass(r.status)+'">'+statusText(r.status)+'</span><div class="muted">'+esc(r.reason||'')+'</div></div><div class="muted">申請：'+(r.created_at?new Date(r.created_at).toLocaleDateString('zh-TW'):'—')+'</div></div>';
    }).join('')||'<p class="muted">沒有符合條件的請假紀錄。</p>';
    loadLeaveAttachmentLinks($('allLeaveRecordsList'));
  }

  async function loadLeaveBalanceStats() {
    $('leaveBalanceList').innerHTML='<p class="muted">統計資料載入中…</p>';
    const {data:people,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,department,is_active')
      .order('department').order('employee_no');
    if(error){$('leaveBalanceList').textContent='讀取員工資料失敗：'+error.message;return;}
    const ids=(people||[]).map(p=>p.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('leaveBalanceList').textContent='讀取特休異動紀錄失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    const active=(people||[]).filter(p=>p.is_active);
    const activeTotal=active.reduce((sum,p)=>sum+(totals[p.user_id]||0),0);
    $('leaveBalanceCount').textContent='在職員工 '+active.length+' 位';
    $('leaveBalanceTotal').textContent=activeTotal.toFixed(1).replace(/\.0$/,'');
    $('leaveBalanceList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">餘額依特休異動紀錄加總，包含年度給假、扣抵、調整及返還。</span><div><label style="display:inline-flex;align-items:center;gap:7px;margin:0 12px 0 0;font-weight:500"><input id="showInactiveLeaveBalances" type="checkbox" style="width:auto" ${includeInactiveLeaveBalances?'checked':''}>顯示停用員工</label><button class="secondary" id="refreshLeaveBalance" type="button">重新統計</button></div></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>目前剩餘特休</th><th>在職狀態</th></tr></thead>
        <tbody>${(people||[]).filter(p=>includeInactiveLeaveBalances||p.is_active).map(p=>`<tr>
          <td>${esc(p.employee_no)}</td><td><b>${esc(p.full_name)}</b></td><td>${esc(p.department||'—')}</td>
          <td><b>${(totals[p.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${p.is_active?'approved':'rejected'}">${p.is_active?'在職':'停用'}</span></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
    $('refreshLeaveBalance').addEventListener('click',loadLeaveBalanceStats);
    $('showInactiveLeaveBalances').addEventListener('change',e=>{includeInactiveLeaveBalances=e.target.checked;loadLeaveBalanceStats();});
  }

  async function loadEmployees() {
    const syncResult=await client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}});
    if(syncResult.error||syncResult.data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',syncResult.error||syncResult.data);
    const {data,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,job_title,department,hire_date,role,is_active')
      .order('department').order('employee_no');
    if(error){$('employeeList').textContent='讀取失敗：'+error.message;return;}
    employeeCache=data||[];
    const ids=employeeCache.map(e=>e.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('employeeList').textContent='讀取特休餘額失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    $('employeeList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">共 ${employeeCache.length} 位員工｜特休餘額依異動紀錄加總</span><button class="primary" id="addEmployeeButton">＋ 新增員工</button></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工</th><th>部門／職稱</th><th>權限</th><th>特休餘額</th><th>狀態</th><th>管理操作</th></tr></thead>
        <tbody>${employeeCache.map(e=>`<tr>
          <td><b>${esc(e.full_name)}</b><small>${esc(e.employee_no)}</small></td>
          <td>${esc(e.department)}<small>${esc(e.job_title||'—')}</small></td>
          <td>${esc(({admin:'管理者',department_manager:'部門主管',employee:'一般員工'})[e.role]||e.role)}</td>
          <td><b>${(totals[e.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${e.is_active?'approved':'rejected'}">${e.is_active?'在職':'停用'}</span></td>
          <td><div class="employee-actions">
            <button class="secondary" data-employee-edit="${e.user_id}">修改</button>
            <button class="secondary" data-employee-balance="${e.user_id}">調整特休</button>
            <button class="secondary" data-employee-reset-password="${e.user_id}">重設密碼</button>
            <button class="${e.is_active?'danger':'secondary'}" data-employee-toggle="${e.user_id}">${e.is_active?'停用':'恢復'}</button>
          </div></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
  }
  const taipeiDate = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const taipeiDateTime = (value) => value ? new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)) : '—';

  async function loadOvertime() {
    const month=$('overtimeMonth').value||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}).slice(0,7);
    $('overtimeMonth').value=month;
    const start=month+'-01';
    const end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    $('overtimeList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('overtime_requests').select('*').gte('overtime_date',start).lt('overtime_date',end).order('overtime_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('overtimeList').textContent='讀取加班紀錄失敗：'+error.message;return;}
    const rows=data||[];
    const approved=rows.filter(x=>x.status==='approved');
    const total=approved.reduce((n,x)=>n+Number(x.hours||0),0);
    const mine=approved.filter(x=>x.user_id===currentUser.id).reduce((n,x)=>n+Number(x.hours||0),0);
    $('overtimeCompanyTotal').textContent=profile.role==='admin'?total.toFixed(1):'—';
    $('overtimeMyTotal').textContent=mine.toFixed(1);
    $('overtimeCount').textContent=rows.length+' 筆';
    const canSeeTeam=profile.role==='admin'||profile.role==='department_manager';
    const employeeTotals={};
    approved.forEach(r=>{
      const key=r.employee_no||r.user_id;
      if(!employeeTotals[key]) employeeTotals[key]={employee_no:r.employee_no||'',name:r.employee_name||'',department:r.department||'',hours:0,count:0};
      employeeTotals[key].hours+=Number(r.hours||0);
      employeeTotals[key].count+=1;
    });
    const summaryRows=Object.values(employeeTotals).sort((x,y)=>y.hours-x.hours);
    $('overtimeEmployeeSummary').innerHTML=canSeeTeam
      ? (summaryRows.length
        ? '<div class="table-wrap"><table><thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>本月核准加班合計</th><th>核准筆數</th></tr></thead><tbody>'+summaryRows.map(x=>'<tr><td>'+esc(x.employee_no)+'</td><td>'+esc(x.name)+'</td><td>'+esc(x.department)+'</td><td><b>'+x.hours.toFixed(2)+' 小時</b></td><td>'+x.count+'</td></tr>').join('')+'</tbody></table></div>'
        : '<p class="muted">本月份尚無已核准的加班紀錄。</p>')
      : '<p class="muted">個人加班合計：'+mine.toFixed(2)+' 小時。</p>';
    $('overtimeList').innerHTML=rows.map(r=>{
      const status={pending_admin:'待管理者核准',approved:'已核准',rejected:'未核准'}[r.status]||r.status;
      const actions=profile.role==='admin'&&r.status==='pending_admin'?'<div class="row-actions"><button class="primary" data-overtime-review="approved" data-id="'+r.id+'">核准</button><button class="danger" data-overtime-review="rejected" data-id="'+r.id+'">不核准</button></div>':'';
      return '<div class="request-row"><div><b>'+esc(r.employee_name)+'｜'+esc(r.employee_no)+'</b><div class="muted">'+esc(r.department)+'｜'+dateText(r.overtime_date)+' '+String(r.start_time).slice(0,5)+'～'+String(r.end_time).slice(0,5)+'</div><div class="muted">'+esc(r.reason)+'</div>'+(r.review_note?'<div class="muted">簽核意見：'+esc(r.review_note)+'</div>':'')+'</div><div><b>'+Number(r.hours).toFixed(2)+' 小時</b></div><div><span class="status '+(r.status==='approved'?'approved':r.status==='rejected'?'rejected':'pending')+'">'+status+'</span></div><div>'+actions+'</div></div>';
    }).join('')||'<p class="muted">本月份尚無加班申請紀錄。</p>';
  }
  $('overtimeForm').addEventListener('submit',async e=>{
    e.preventDefault();
    say('overtimeMessage','送出中…');
    const payload={user_id:currentUser.id,overtime_date:$('overtimeDate').value,start_time:$('overtimeStart').value,end_time:$('overtimeEnd').value,reason:$('overtimeReason').value.trim()};
    if(!payload.overtime_date||!payload.start_time||!payload.end_time||!payload.reason){say('overtimeMessage','請完整填寫加班日期、時間及原因。');return;}
    if(payload.end_time<=payload.start_time){say('overtimeMessage','結束時間必須晚於開始時間；跨日加班請分開申請。');return;}
    const {error}=await client.from('overtime_requests').insert(payload);
    if(error){say('overtimeMessage','送出失敗：'+error.message);return;}
    $('overtimeForm').reset();say('overtimeMessage','加班申請已送出，等待管理者核准。',true);await loadOvertime();
  });
  $('overtimeMonth').addEventListener('change',loadOvertime);
  $('overtimeList').addEventListener('click',async e=>{
    const b=e.target.closest('[data-overtime-review]');
    if(!b)return;
    if(profile.role!=='admin'){alert('僅管理者可以核准加班申請。');return;}
    const note=prompt('簽核意見（可留空）：')||'';
    b.disabled=true;
    const {error}=await client.rpc('review_overtime_request',{p_request_id:b.dataset.id,p_decision:b.dataset.overtimeReview,p_review_note:note});
    if(error){alert('簽核失敗：'+error.message);b.disabled=false;return;}
    await loadOvertime();
  });

  async function loadAttendance() {
    const today=taipeiDate();
    $('attendanceToday').textContent=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'long',day:'numeric',weekday:'long'}).format(new Date());
    $('attendanceMonthFilter').value=$('attendanceMonthFilter').value||today.slice(0,7);
    const month=$('attendanceMonthFilter').value;
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    const {data:mine,error:mineError}=await client.from('attendance_records').select('*').eq('user_id',currentUser.id).gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false});
    if(mineError){$('myAttendanceList').textContent='讀取失敗：'+mineError.message;return;}
    const todayRecord=(mine||[]).find(r=>r.work_date===today);
    $('attendanceStatus').textContent=!todayRecord?'尚未上班打卡':todayRecord.check_out_at?'已完成今日上下班打卡':'已上班打卡，尚未下班';
    $('clockInButton').disabled=!!todayRecord;
    $('clockOutButton').disabled=!todayRecord||!!todayRecord.check_out_at;
    $('myAttendanceList').innerHTML=(mine||[]).map(r=>`<div class="attendance-row"><div><b>${dateText(r.work_date)}</b><small>${r.work_date===today?'今日':''}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`).join('')||'<p class="muted">目前沒有打卡紀錄。</p>';
    const canViewTeam=['admin','department_manager'].includes(profile.role);
    $('attendanceAdminSection').classList.toggle('hidden',!canViewTeam);
    if(canViewTeam) await loadTeamAttendance();
  }
  async function loadTeamAttendance() {
    const month=$('attendanceMonthFilter').value||taipeiDate().slice(0,7);
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    let query=client.from('attendance_records').select('*').gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false}).order('department').order('employee_no');
    if(profile.role==='department_manager') query=query.eq('department',profile.department);
    const [{data:records,error},{data:people, error:peopleError}]=await Promise.all([
      query,
      client.from('employee_profiles').select('user_id,full_name,employee_no,department')
    ]);
    if(error||peopleError){$('attendanceTeamList').textContent='讀取失敗：'+(error||peopleError).message;return;}
    const byId=Object.fromEntries((people||[]).map(p=>[p.user_id,p]));
    $('attendanceTeamList').innerHTML=(records||[]).map(r=>{
      const person=byId[r.user_id]||{};
      return `<div class="attendance-row"><div><b>${esc(person.full_name||r.employee_no)}</b><small>${esc(r.employee_no)}｜${esc(r.department)}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`;
    }).join('')||'<p class="muted">該日期尚無打卡紀錄。</p>';
  }
  function previousTaipeiMonth(){const d=new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Taipei'}));d.setDate(1);d.setMonth(d.getMonth()-1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');}
  function archiveMonthRange(month){const a=month.split('-').map(Number);return {start:month+'-01',end:new Date(Date.UTC(a[0],a[1],1)).toISOString().slice(0,10)};}
  function archiveTaipeiTime(v){return v?new Date(v).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'';}
  async function loadAttendanceArchive(){
    if(profile?.role!=='admin'){goto('overview');return;}
    if(!$('attendanceArchiveMonth').value)$('attendanceArchiveMonth').value=previousTaipeiMonth();
    const month=$('attendanceArchiveMonth').value,range=archiveMonthRange(month);
    const nowMonth=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
    if(month>=nowMonth){say('attendanceArchiveMessage','只能歸檔已結束的月份，請選擇上個月或更早月份。');$('downloadAttendanceArchive').disabled=true;return;}
    $('downloadAttendanceArchive').disabled=true;$('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage','正在整理全體員工出勤資料…');
    const [pr,lr]=await Promise.all([client.from('employee_profiles').select('user_id,employee_no,full_name,department,is_active').eq('is_active',true).order('department').order('employee_no'),client.from('attendance_archive_logs').select('*').order('archive_month',{ascending:false})]);
    if(pr.error||lr.error){say('attendanceArchiveMessage','讀取歸檔資料失敗：'+(pr.error||lr.error).message);return;}
    const records=[];for(let offset=0;;offset+=1000){const r=await client.from('attendance_records').select('*').gte('work_date',range.start).lt('work_date',range.end).order('work_date').order('employee_no').range(offset,offset+999);if(r.error){say('attendanceArchiveMessage','讀取打卡紀錄失敗：'+r.error.message);return;}records.push(...(r.data||[]));if(!r.data||r.data.length<1000)break;}
    const people=pr.data||[],byId=Object.fromEntries(people.map(p=>[p.user_id,p]));
    const rows=records.map(r=>{const p=byId[r.user_id]||{},a=[];if(!r.check_in_at)a.push('缺少上班打卡');if(!r.check_out_at)a.push('缺少下班打卡');return {'員工編號':r.employee_no||p.employee_no||'','員工姓名':p.full_name||'','部門':r.department||p.department||'','出勤日期':r.work_date||'','上班打卡時間':archiveTaipeiTime(r.check_in_at),'下班打卡時間':archiveTaipeiTime(r.check_out_at),'上班GPS緯度':r.check_in_latitude??'','上班GPS經度':r.check_in_longitude??'','上班定位精度(公尺)':r.check_in_accuracy??'','上班距公司距離(公尺)':r.check_in_distance_m??'','下班GPS緯度':r.check_out_latitude??'','下班GPS經度':r.check_out_longitude??'','下班定位精度(公尺)':r.check_out_accuracy??'','下班距公司距離(公尺)':r.check_out_distance_m??'','異常提示':a.join('；')};});
    const sm=new Map(people.map(p=>[p.employee_no,{'員工編號':p.employee_no,'員工姓名':p.full_name,'部門':p.department,'出勤紀錄天數':0,'缺少上班打卡':0,'缺少下班打卡':0,'完整打卡天數':0}]));
    records.forEach(r=>{const p=byId[r.user_id],s=p&&sm.get(p.employee_no);if(!s)return;s['出勤紀錄天數']++;if(!r.check_in_at)s['缺少上班打卡']++;if(!r.check_out_at)s['缺少下班打卡']++;if(r.check_in_at&&r.check_out_at)s['完整打卡天數']++;});
    const done=(lr.data||[]).find(x=>String(x.archive_month).slice(0,7)===month);attendanceArchiveCache={month,rows,summary:[...sm.values()],people,done};attendanceArchiveConfirmed=false;
    $('attendanceArchiveRows').textContent=String(rows.length);$('attendanceArchiveEmployees').textContent=String(people.length);$('attendanceArchiveAnomalies').textContent=String(rows.filter(x=>x['異常提示']).length);$('attendanceArchiveStatus').value=done?'已確認歸檔｜'+archiveTaipeiTime(done.confirmed_at):'尚未確認歸檔';$('downloadAttendanceArchive').disabled=false;
    $('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage',done?'此月份已有歸檔確認紀錄；仍可重新下載備份。':'資料整理完成。請下載 Excel 並確認已存入指定硬碟及資料夾。',true);
    $('attendanceArchiveHistory').innerHTML=(lr.data||[]).map(x=>'<div class="request-row"><div><b>'+esc(String(x.archive_month).slice(0,7))+'</b><small>'+esc(x.file_name)+'</small></div><div>'+Number(x.row_count)+' 筆紀錄</div><div>'+esc(x.confirmed_employee_no)+'</div><div><span class="status approved">已確認</span></div></div>').join('')||'<p class="muted">尚無已確認的歸檔月份。</p>';
  }
  async function downloadAttendanceArchive(){if(!attendanceArchiveCache||!window.XLSX){say('attendanceArchiveMessage','Excel 模組尚未載入或資料尚未整理完成。');return;}const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',wb=XLSX.utils.book_new(),d=XLSX.utils.json_to_sheet(c.rows),s=XLSX.utils.json_to_sheet(c.summary);d['!cols']=[{wch:14},{wch:12},{wch:14},{wch:14},{wch:22},{wch:22},{wch:15},{wch:15},{wch:18},{wch:20},{wch:15},{wch:15},{wch:18},{wch:20},{wch:24}];XLSX.utils.book_append_sheet(wb,d,'每日打卡明細');XLSX.utils.book_append_sheet(wb,s,'員工月統計');try{const bytes=XLSX.write(wb,{bookType:'xlsx',type:'array'}),blob=new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});if(window.showSaveFilePicker){const handle=await window.showSaveFilePicker({suggestedName:name,types:[{description:'Excel 活頁簿',accept:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['.xlsx']}}]});const writable=await handle.createWritable();await writable.write(blob);await writable.close();}else{XLSX.writeFile(wb,name);}attendanceArchiveConfirmed=true;$('confirmAttendanceArchive').disabled=!!c.done;say('attendanceArchiveMessage',window.showSaveFilePicker?'檔案已儲存。請確認位置無誤後，再按「我已儲存檔案，確認完成歸檔」。':'已啟動 Excel 下載。請在瀏覽器下載設定中選擇儲存位置，確認檔案已存妥後再按「我已儲存檔案，確認完成歸檔」。',true);}catch(e){if(e&&e.name==='AbortError'){say('attendanceArchiveMessage','您已取消儲存，尚未完成下載或歸檔。');return;}say('attendanceArchiveMessage','Excel 儲存失敗：'+(e.message||e));}}
  async function confirmAttendanceArchive(){if(!attendanceArchiveCache||!attendanceArchiveConfirmed){say('attendanceArchiveMessage','請先下載 Excel，並確認檔案已儲存完成。');return;}if(attendanceArchiveCache.done){say('attendanceArchiveMessage','此月份已經確認歸檔，不需重複登記。',true);return;}if(!confirm('請再次確認 Excel 檔案已儲存至指定硬碟及資料夾。確認後將登記本月份已完成歸檔。'))return;const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',r=await client.from('attendance_archive_logs').insert({archive_month:c.month+'-01',file_name:name,row_count:c.rows.length,employee_count:c.people.length,confirmed_by:currentUser.id,confirmed_employee_no:profile.employee_no});if(r.error){say('attendanceArchiveMessage','歸檔確認登記失敗：'+r.error.message);return;}say('attendanceArchiveMessage','已完成本月份歸檔確認。系統只記錄確認資訊，不會刪除原始打卡資料。',true);await loadAttendanceArchive();}
  function getPunchLocation() {
    return new Promise((resolve,reject)=>{
      if(!navigator.geolocation){reject(new Error('此裝置或瀏覽器不支援 GPS 定位，無法打卡。'));return;}
      navigator.geolocation.getCurrentPosition(
        position=>{
          const {latitude,longitude,accuracy}=position.coords;
          if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||!Number.isFinite(accuracy)){
            reject(new Error('無法取得有效 GPS 座標，請確認定位功能後重試。'));return;
          }
          resolve({p_latitude:latitude,p_longitude:longitude,p_accuracy:accuracy});
        },
        error=>{
          const messages={
            1:'您尚未允許定位權限，請在瀏覽器設定允許此網站使用位置後再打卡。',
            2:'目前無法取得 GPS 位置，請確認裝置定位已開啟並移至訊號較佳處。',
            3:'GPS 定位逾時，請稍後重試。'
          };
          reject(new Error(messages[error.code]||'GPS 定位失敗，無法打卡。'));
        },
        {enableHighAccuracy:true,timeout:20000,maximumAge:0}
      );
    });
  }
  async function clockAction(action) {
    const button=$(action==='clock_in'?'clockInButton':'clockOutButton');
    button.disabled=true;
    try {
      const location=await getPunchLocation();
      const {error}=await client.rpc(action,location);
      if(error) throw error;
      alert(action==='clock_in'?'上班打卡成功。':'下班打卡成功。');
    } catch(error) {
      alert('打卡失敗：'+(error.message||'請確認定位權限及公司打卡範圍。'));
    } finally {
      await loadAttendance();
    }
  }
  $('clockInButton').addEventListener('click',()=>clockAction('clock_in'));
  $('clockOutButton').addEventListener('click',()=>clockAction('clock_out'));
  $('attendanceRefreshButton').addEventListener('click',loadTeamAttendance);
  $('attendanceMonthFilter').addEventListener('change',loadAttendance);
  function openEmployeeEdit(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('employeeEditUserId').value=e.user_id;
    $('employeeEditNo').value=e.employee_no;
    $('employeeEditName').value=e.full_name;
    $('employeeEditTitle').value=e.job_title||'';
    $('employeeEditDepartment').value=e.department;
    $('employeeEditHireDate').value=e.hire_date||'';
    $('employeeEditRole').value=e.role;
    $('employeeEditMessage').textContent='';
    $('employeeEditDialog').showModal();
  }
  function openEmployeeBalance(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('balanceEmployeeId').value=e.user_id;
    $('balanceEmployeeName').textContent=e.full_name+'（'+e.employee_no+'）';
    $('balanceHours').value='';
    $('balanceNote').value='';
    $('balanceMessage').textContent='';
    $('employeeBalanceDialog').showModal();
  }
  async function saveEmployeeEdit(ev) {
    ev.preventDefault();
    const id=$('employeeEditUserId').value;
    const payload={full_name:$('employeeEditName').value.trim(),job_title:$('employeeEditTitle').value.trim(),
      department:$('employeeEditDepartment').value.trim(),hire_date:$('employeeEditHireDate').value||null,
      role:$('employeeEditRole').value,updated_at:new Date().toISOString()};
    if(!payload.full_name||!payload.department){say('employeeEditMessage','姓名及部門不可空白。');return;}
    if(id===currentUser.id && (!profile.is_active || payload.role!=='admin')){say('employeeEditMessage','不可停用自己或移除自己的管理者權限。');return;}
    const {error}=await client.from('employee_profiles').update(payload).eq('user_id',id);
    if(error){say('employeeEditMessage','儲存失敗：'+error.message);return;}
    $('employeeEditDialog').close(); await loadEmployees();
    if(id===currentUser.id){await loadProfile();}
  }
  async function saveEmployeeBalance(ev) {
    ev.preventDefault();
    const id=$('balanceEmployeeId').value, hours=Number($('balanceHours').value), note=$('balanceNote').value.trim();
    if(!Number.isFinite(hours)||hours===0||!note){say('balanceMessage','請輸入非 0 時數及異動原因。');return;}
    const {error}=await client.rpc('adjust_employee_leave_balance',{p_employee_user_id:id,p_hours:hours,p_note:note});
    if(error){say('balanceMessage','調整失敗：'+error.message);return;}
    $('employeeBalanceDialog').close(); await loadEmployees();
  }
  async function toggleEmployee(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    if(id===currentUser.id){alert('為避免管理者將自己停用，不能在此操作自己的帳號。');return;}
    const action=e.is_active?'停用':'恢復';
    if(!confirm(`確定要${action}「${e.full_name}」嗎？`))return;
    const {data,error}=await client.functions.invoke('manage-employee-status',{body:{user_id:id,active:!e.is_active}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try{const response=error.context;if(response&&typeof response.clone==='function'){const body=await response.clone().json();detail=body?.error||detail;}}catch(_){}
      alert(action+'失敗：'+detail);
      await loadEmployees();
      return;
    }
    if(data?.success!==true){alert(action+'失敗：'+(data?.error||'伺服器未確認操作結果'));return;}
    alert('已'+action+'「'+e.full_name+'」的帳號。'+(!e.is_active?'該員工必須重新登入才能使用系統。':''));
    await loadEmployees();
  }
  $('employeeList').addEventListener('click',e=>{
    if(e.target.closest('#addEmployeeButton')) { openAddEmployee(); return; }
    const edit=e.target.closest('[data-employee-edit]');
    const balance=e.target.closest('[data-employee-balance]');
    const toggle=e.target.closest('[data-employee-toggle]');
    const reset=e.target.closest('[data-employee-reset-password]');
    if(edit)openEmployeeEdit(edit.dataset.employeeEdit);
    if(balance)openEmployeeBalance(balance.dataset.employeeBalance);
    if(toggle)toggleEmployee(toggle.dataset.employeeToggle);
    if(reset)resetEmployeePassword(reset.dataset.employeeResetPassword);
  });
  async function resetEmployeePassword(id) {
    const employee=employeeCache.find(x=>x.user_id===id); if(!employee)return;
    if(id===currentUser.id){alert('不能透過此功能重設自己的密碼。');return;}
    if(!confirm('確定將「'+employee.full_name+'」的初始密碼重設為員工編號「'+employee.employee_no+'」嗎？重設後首次登入會要求修改密碼。'))return;
    const {data,error}=await client.functions.invoke('reset-employee-password',{body:{user_id:id}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try {
        const response=error.context;
        if(response && typeof response.clone==='function'){
          const body=await response.clone().json();
          detail=body?.error ? body.error+(body.reason?'\n原因：'+body.reason:'')+(body.role?'\n目前權限：'+body.role:'')+(body.is_active!==undefined?'\n帳號啟用狀態：'+body.is_active:'') : JSON.stringify(body);
        }
      } catch {}
      alert('密碼重設失敗：\n'+detail);
      return;
    }
    const confirmedName=data?.fullName||data?.full_name||employee.full_name;
    const confirmedNo=data?.employeeNo||data?.employee_no||employee.employee_no;
    if(data?.success!==true){alert('密碼重設尚未完成，請勿交付初始密碼。\n'+(data?.error||'請稍後再試'));return;}
    alert('密碼已成功重設。\n員工：'+confirmedName+'\n登入帳號：'+confirmedNo.toLowerCase()+'@jinshiuan.local\n初始密碼：'+confirmedNo+'\n請員工首次登入後立即修改密碼。');
  }
  function openAddEmployee() {
    $('addEmployeeForm').reset();
    $('newEmployeeLeave').value='0';
    $('addEmployeeMessage').textContent='';
    $('addEmployeeDialog').showModal();
  }
  async function saveNewEmployee(ev) {
    ev.preventDefault();
    const payload={
      employee_no:$('newEmployeeNo').value.trim().toUpperCase(),
      full_name:$('newEmployeeName').value.trim(),
      job_title:$('newEmployeeTitle').value.trim(),
      department:$('newEmployeeDepartment').value.trim(),
      hire_date:$('newEmployeeHireDate').value||null,
      role:$('newEmployeeRole').value,
      initial_leave_hours:Number($('newEmployeeLeave').value||0)
    };
    if(!/^[A-Z0-9-]{4,30}$/.test(payload.employee_no)){say('addEmployeeMessage','員工編號請使用 4～30 位英文字母、數字或連字號。');return;}
    if(!payload.full_name||!payload.department){say('addEmployeeMessage','姓名及部門不可空白。');return;}
    if(!Number.isFinite(payload.initial_leave_hours)||payload.initial_leave_hours<0){say('addEmployeeMessage','初始特休時數不可小於 0。');return;}
    const button=$('saveNewEmployee');
    button.disabled=true; button.textContent='建立中…';
    const {data,error}=await client.functions.invoke('create-employee',{body:payload});
    button.disabled=false; button.textContent='建立員工帳號';
    if(error){say('addEmployeeMessage','建立失敗：'+(data?.error||error.message));return;}
    $('addEmployeeDialog').close();
    alert('員工建立成功！\n登入帳號：'+data.account+'\n初始密碼：'+data.initialPassword+'\n請妥善交付員工，首次登入必須修改密碼。');
    await loadEmployees();
  }
  $('employeeEditForm').addEventListener('submit',saveEmployeeEdit);
  $('addEmployeeForm').addEventListener('submit',saveNewEmployee);
  $('cancelAddEmployee').addEventListener('click',()=>$('addEmployeeDialog').close());
  $('employeeBalanceForm').addEventListener('submit',saveEmployeeBalance);
  $('cancelEmployeeEdit').addEventListener('click',()=>$('employeeEditDialog').close());
  $('cancelEmployeeBalance').addEventListener('click',()=>$('employeeBalanceDialog').close());
  let reviewingCancellation=false;
  async function requestCancellation(id) {
    const reason=prompt('請填寫取消原因：');
    if(reason===null) return;
    if(!reason.trim()){alert('請填寫取消原因。');return;}
    const {error}=await client.rpc('request_leave_cancellation',{p_request_id:id,p_reason:reason.trim()});
    if(error){alert('取消申請失敗：'+error.message);return;}
    await loadRequests();
    await loadOverview();
    alert('取消申請已送出。尚未核准的假單會直接取消；已核准假單將依原簽核流程審核。');
  }
  async function openReview(id) {
    const {data,error}=await client.from('leave_requests').select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department)').eq('id',id).single();
    if(error){alert(error.message);return;}
    reviewingCancellation=String(data.cancellation_status||'').startsWith('pending_cancel_');
    reviewStage=data.status;
    $('reviewRequestId').value=id;
    $('reviewTitle').textContent=(data.employee_profiles?.full_name||'員工')+'｜'+data.leave_type+'｜'+data.hours+' 小時'+(reviewingCancellation?'｜取消申請':'');
    $('reviewNote').value='';
    const attachmentBox=$('reviewLeaveAttachments');
    if(attachmentBox){attachmentBox.innerHTML='<span class="muted">附件載入中…</span>';loadLeaveAttachmentLinks(attachmentBox,id);}
    $('reviewDialog').showModal();
  }
  async function submitReview(decision) {
    const id=$('reviewRequestId').value;
    const rpcName=reviewingCancellation?'review_leave_cancellation':'review_leave_request';
    const {error}=await client.rpc(rpcName,{p_request_id:id,p_decision:decision,p_review_note:$('reviewNote').value||''});
    if(error){say('reviewMessage','處理失敗：'+error.message);return;}
    $('reviewDialog').close();
    await loadApprovals();
    await loadOverview();
  }

  let generalApprovalCache=[];
  const generalStageLabel={supervisor:'部門主管簽核',admin:'管理者簽核',executive:'經營管理簽核',applicant:'待申請人補充',completed:'已結案'};
  function isGeneralSupervisor(r){return (profile.role==='department_manager'&&profile.department===r.department)||(profile.role==='admin'&&r.department==='業務部'&&!['JIN201001','JIN210823'].includes(profile.employee_no));}
  function canReviewGeneral(r){
    if(r.status!=='pending') return false;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    if(r.current_stage==='executive') return ['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  function canResubmitGeneral(r){
    if(r.status!=='returned') return false;
    if(r.current_stage==='applicant') return r.applicant_user_id===currentUser.id;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  async function loadGeneralApprovalNumbers(){
    const select=$('generalApprovalNo');
    const previous=select.value;
    select.innerHTML='<option value="">請選擇簽呈單號</option>';
    const {data:usedData,error}=await client.rpc('get_used_general_approval_numbers');
    if(error){select.innerHTML='<option value="">單號載入失敗：'+esc(error.message)+'</option>';return;}
    const used=new Set(usedData||[]);
    for(let n=1;n<=9999;n++){
      const no='JIS-2027'+String(n).padStart(4,'0');
      const option=document.createElement('option');
      option.value=no;
      option.textContent=used.has(no)?no+'（已使用）':no;
      if(used.has(no)){option.disabled=true;option.style.backgroundColor='#111';option.style.color='#fff';}
      select.appendChild(option);
    }
    if(previous&&!used.has(previous))select.value=previous;
  }
  async function loadGeneralApprovals(){
    await loadGeneralApprovalNumbers();
    $('generalApprovalDate').value=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    $('generalApprovalApplicant').value=profile.full_name;
    $('generalApprovalDepartment').value=profile.department;
    $('generalApprovalList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').order('created_at',{ascending:false});
    if(error){$('generalApprovalList').textContent='讀取失敗：'+error.message;return;}
    generalApprovalCache=data||[];
    const completed=generalApprovalCache.filter(r=>r.status==='approved');
    const own=generalApprovalCache.filter(r=>r.applicant_user_id===currentUser.id&&r.status!=='approved');
    const inbox=generalApprovalCache.filter(r=>r.applicant_user_id!==currentUser.id&&(canReviewGeneral(r)||canResubmitGeneral(r)));
    const renderCard=r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      const status=r.status==='approved'?'已核准結案':r.status==='returned'?'已退回補充':'簽核中';
      const buttons=canReviewGeneral(r)?'<div class="row-actions"><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div>':'';
      const resubmit=canResubmitGeneral(r)?'<label>補充內容<textarea id="general-resubmit-'+r.id+'" rows="3">'+esc(r.description)+'</textarea></label><button class="primary" data-general-resubmit="'+r.id+'">補充後重新送簽</button>':'';
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status '+(r.status==='approved'?'approved':'pending')+'">'+status+'</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div data-general-files="'+r.id+'">附件載入中…</div><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button></div>'+buttons+resubmit+'<details style="margin-top:10px"><summary>查看簽核歷程</summary><div class="muted" data-general-logs="'+r.id+'">載入中…</div></details></article>';
    };
    $('generalApprovalList').innerHTML='<h3>待我簽核（'+inbox.length+'）</h3>'+(inbox.map(renderCard).join('')||'<p class="muted">目前沒有待簽核案件。</p>')+'<hr><h3>我的申請（'+own.length+'）</h3>'+(own.map(renderCard).join('')||'<p class="muted">尚無申請紀錄。</p>')+'<hr><h3>已完成簽核紀錄（'+completed.length+'）</h3><p class="muted">以下為目前帳號依系統權限可查閱的已核准結案案件；可開啟簽核歷程或列印完整簽核單。</p>'+(completed.map(renderCard).join('')||'<p class="muted">目前尚無已完成簽核紀錄。</p>');
    $('generalApprovalList').querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    $('generalApprovalList').querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    $('generalApprovalList').querySelectorAll('[data-general-files]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_attachments').select('*').eq('request_id',el.dataset.generalFiles).eq('file_category','general').order('created_at');
      if(error){el.textContent='附件讀取失敗：'+error.message;return;}
      if(!data?.length){el.innerHTML='<span class="muted">無附件</span>';return;}
      const links=await Promise.all(data.map(async file=>{
        const signed=await client.storage.from('general-approval-files').createSignedUrl(file.storage_path,3600);
        return signed.error?'<span>'+esc(file.file_name)+'（無法開啟）</span>':'<a target="_blank" rel="noopener" href="'+signed.data.signedUrl+'">'+esc(file.file_name)+'</a>';
      }));
      el.innerHTML='<div class="muted">附件：'+links.join('、')+'</div>';
    });
    $('generalApprovalList').querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    $('generalApprovalList').querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
    $('generalApprovalList').querySelectorAll('[data-general-resubmit]').forEach(b=>b.addEventListener('click',()=>resubmitGeneralApproval(b.dataset.generalResubmit)));
    $('generalApprovalList').querySelectorAll('[data-general-logs]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_logs').select('*').eq('request_id',el.dataset.generalLogs).order('created_at');
      el.textContent=error?'歷程讀取失敗：'+error.message:(data||[]).map(x=>new Date(x.created_at).toLocaleString('zh-TW')+'｜'+x.actor_name+'｜'+({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'重新送簽'}[x.action]||x.action)+'｜'+(x.note||'')).join('\n')||'尚無歷程';
      el.style.whiteSpace='pre-wrap';
    });
  }
  async function printGeneralApproval(id){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    win.document.write('<p style="font-family:sans-serif;padding:24px">正在整理簽核單…</p>');
    const r=generalApprovalCache.find(x=>x.id===id);
    if(!r){win.close();alert('找不到申請資料，請重新整理。');return;}
    const [{data:logs,error:logError},{data:files,error:fileError}]=await Promise.all([
      client.from('general_approval_logs').select('*').eq('request_id',id).order('created_at'),
      client.from('general_approval_attachments').select('*').eq('request_id',id).eq('file_category','general').order('created_at')
    ]);
    if(logError||fileError){win.document.body.innerHTML='<p>讀取列印資料失敗：'+esc(logError?.message||fileError?.message)+'</p>';return;}
    const fileLinks=await Promise.all((files||[]).map(async f=>{
      const {data,error}=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      return '<li>'+esc(f.file_name)+(error?'（無法取得檔案連結）':' — <a href="'+data.signedUrl+'">開啟附件</a>')+'</li>';
    }));
    const logRows=(logs||[]).map(x=>'<tr><td>'+new Date(x.created_at).toLocaleString('zh-TW')+'</td><td>'+esc(x.actor_name)+'</td><td>'+esc(({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'補充後重新送簽'}[x.action]||x.action))+'</td><td>'+esc(x.note||'')+'</td></tr>').join('');
    const status=r.status==='approved'?'已核准結案':r.status==='returned'?'退回補充':'簽核中';
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>一般簽核單 - '+esc(r.subject)+'</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:8px;text-align:left;vertical-align:top}th{width:18%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:80px}.muted{color:#555}@media print{body{margin:12mm}a{color:#000;text-decoration:none}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單</h1><table><tr><th>簽呈單號</th><td>'+esc(r.document_no||'未編號')+'</td><th>申請日期</th><td>'+new Date(r.created_at).toLocaleDateString('zh-TW')+'</td><th>目前狀態</th><td>'+status+'</td></tr><tr><th>申請人</th><td>'+esc(r.applicant_name)+'</td><th>部門</th><td>'+esc(r.department)+'</td></tr><tr><th>申請類別</th><td>'+esc(r.category)+'</td><th>申請金額</th><td>'+(r.amount===null?'—':Number(r.amount).toLocaleString('zh-TW')+' 元')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject)+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(r.description)+'</td></tr></table><h3>附件清單</h3><ul>'+((fileLinks.length?fileLinks.join(''):'<li>無附件</li>'))+'</ul><h3>簽核歷程及意見</h3><table><thead><tr><th>日期時間</th><th>簽核人</th><th>動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+logRows+'</tbody></table><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\/script></html>');
    win.document.close();
  }

  let certificateArchiveRows=[];
  let standaloneCertificateRows=[];
  function renderCertificateArchive(){
    const q=($('certificateArchiveSearch').value||'').trim().toLowerCase();
    const rows=certificateArchiveRows.filter(x=>[x.file_name,x.document_no,x.applicant_name,x.department,x.subject].some(v=>String(v||'').toLowerCase().includes(q)));
    $('certificateArchiveList').innerHTML='<p class="muted">共 '+rows.length+' 份簽呈附帶證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">'+esc(x.document_no||'未編號')+'｜'+esc(x.applicant_name||'')+'｜'+esc(x.department||'')+'</div><div>'+esc(x.subject||'')+'｜上傳時間：'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載證照</a></div></article>').join('')||'<p class="muted">目前沒有簽呈附帶證照。</p>';
  }
  function renderStandaloneCertificates(){
    const q=($('standaloneCertificateSearch').value||'').trim().toLowerCase();
    const rows=standaloneCertificateRows.filter(x=>[x.file_name,x.uploader_name,x.uploader_employee_no,x.note].some(v=>String(v||'').toLowerCase().includes(q)));
    $('standaloneCertificateList').innerHTML='<p class="muted">共 '+rows.length+' 份獨立歸檔證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">上傳人：'+esc(x.uploader_name)+'（'+esc(x.uploader_employee_no)+'）｜'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div>'+esc(x.note||'無備註')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載</a><button class="danger" type="button" data-delete-certificate="'+x.id+'">刪除</button></div></article>').join('')||'<p class="muted">目前沒有獨立歸檔證照。</p>';
    $('standaloneCertificateList').querySelectorAll('[data-delete-certificate]').forEach(b=>b.addEventListener('click',()=>deleteStandaloneCertificate(b.dataset.deleteCertificate)));
  }
  async function loadCertificateArchive(){
    if(!(profile.role==='admin'||['JIN201001','JIN210823'].includes(profile.employee_no)))return;
    $('certificateArchiveList').innerHTML='<p class="muted">簽呈證照載入中…</p>';
    $('standaloneCertificateList').innerHTML='<p class="muted">獨立證照載入中…</p>';
    const [linked,standalone]=await Promise.all([
      client.from('general_approval_attachments').select('id,request_id,file_name,storage_path,created_at').eq('file_category','certificate').order('created_at',{ascending:false}),
      client.from('certificate_archive').select('*').order('created_at',{ascending:false})
    ]);
    if(linked.error){$('certificateArchiveList').textContent='簽呈證照讀取失敗：'+linked.error.message;return;}
    if(standalone.error){$('standaloneCertificateList').textContent='獨立證照讀取失敗：'+standalone.error.message;return;}
    const ids=[...new Set((linked.data||[]).map(x=>x.request_id))];
    let requests=[];
    if(ids.length){
      const result=await client.from('general_approvals').select('id,document_no,applicant_name,department,subject').in('id',ids);
      if(result.error){$('certificateArchiveList').textContent='簽呈資料讀取失敗：'+result.error.message;return;}
      requests=result.data||[];
    }
    const byId=new Map(requests.map(x=>[x.id,x]));
    certificateArchiveRows=[];
    for(const f of (linked.data||[])){
      const signed=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)certificateArchiveRows.push({...f,...(byId.get(f.request_id)||{}),signed_url:signed.data.signedUrl});
    }
    standaloneCertificateRows=[];
    for(const f of (standalone.data||[])){
      const signed=await client.storage.from('certificate-archive-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)standaloneCertificateRows.push({...f,signed_url:signed.data.signedUrl});
    }
    renderCertificateArchive();
    renderStandaloneCertificates();
  }
  async function uploadStandaloneCertificates(event){
    event.preventDefault();
    const files=[...$('standaloneCertificateFiles').files];
    const allowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(!files.length){say('standaloneCertificateMessage','請先選擇證照檔案。');return;}
    if(files.some(f=>!allowed.test(f.name))){say('standaloneCertificateMessage','僅支援 PDF 或圖片格式。');return;}
    if(files.some(f=>f.size>10*1024*1024)){say('standaloneCertificateMessage','單一檔案不可超過 10MB。');return;}
    say('standaloneCertificateMessage','正在上傳…');
    const errors=[];
    for(const file of files){
      const extension=(file.name.match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase()||'bin';
      const path=currentUser.id+'/'+crypto.randomUUID()+'.'+extension;
      const uploaded=await client.storage.from('certificate-archive-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){errors.push(file.name+'：'+uploaded.error.message);continue;}
      const saved=await client.from('certificate_archive').insert({uploader_user_id:currentUser.id,uploader_employee_no:profile.employee_no,uploader_name:profile.full_name,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,note:$('standaloneCertificateNote').value.trim()||null});
      if(saved.error){errors.push(file.name+'：資料登錄失敗 '+saved.error.message);await client.storage.from('certificate-archive-files').remove([path]);}
    }
    $('standaloneCertificateForm').reset();
    say('standaloneCertificateMessage',errors.length?'部分上傳失敗：'+errors.join('；'):'證照已上傳並歸檔。');
    await loadCertificateArchive();
  }
  async function deleteStandaloneCertificate(id){
    if(!confirm('確定刪除此筆獨立證照歸檔？'))return;
    const row=standaloneCertificateRows.find(x=>x.id===id);
    if(!row)return;
    const removed=await client.storage.from('certificate-archive-files').remove([row.storage_path]);
    if(removed.error){alert('檔案刪除失敗：'+removed.error.message);return;}
    const deleted=await client.from('certificate_archive').delete().eq('id',id);
    if(deleted.error){alert('資料刪除失敗：'+deleted.error.message);return;}
    await loadCertificateArchive();
  }

  async function reviewGeneralApproval(id,decision){
    const note=prompt(decision==='approved'?'請填寫簽核意見：':'請填寫退回原因及補充說明：');
    if(note===null)return;
    if(!note.trim()){alert('請填寫簽核意見／退回原因。');return;}
    const {error}=await client.rpc('review_general_approval',{p_request_id:id,p_decision:decision,p_note:note.trim()});
    if(error){alert('簽核處理失敗：'+error.message);return;}
    $('generalApprovalDetailDialog').close();\n    await Promise.all([loadGeneralApprovals(),loadGeneralApprovalInbox()]);alert(decision==='approved'?'已完成本階段簽核。':'已退回上一階段，並保留退回說明。');
  }
  async function resubmitGeneralApproval(id){
    const desc=$('general-resubmit-'+id).value.trim();
    if(!desc){alert('請補充申請內容後再重新送出。');return;}
    const {error}=await client.rpc('resubmit_general_approval',{p_request_id:id,p_description:desc});
    if(error){alert('重新送簽失敗：'+error.message);return;}
    await loadGeneralApprovals();alert('已補充並送往下一簽核階段。');
  }
  function printGeneralApprovalDraft(){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    const value=id=>$(id).value||'';
    const amount=value('generalApprovalAmount');
    const taxType=value('generalApprovalTaxType');
    const amountText=amount?'
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amountText)+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(amount).toLocaleString('zh-TW')+'元整（'+taxType+'）':'—';
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amount?Number(amount).toLocaleString('zh-TW')+' 元':'—')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(r.amount).toLocaleString('zh-TW')+'元整（'+esc(r.tax_type||'未註明')+'）')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject)+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(r.description)+'</td></tr></table><h3>附件清單</h3><ul>'+((fileLinks.length?fileLinks.join(''):'<li>無附件</li>'))+'</ul><h3>簽核歷程及意見</h3><table><thead><tr><th>日期時間</th><th>簽核人</th><th>動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+logRows+'</tbody></table><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\/script></html>');
    win.document.close();
  }

  let certificateArchiveRows=[];
  let standaloneCertificateRows=[];
  function renderCertificateArchive(){
    const q=($('certificateArchiveSearch').value||'').trim().toLowerCase();
    const rows=certificateArchiveRows.filter(x=>[x.file_name,x.document_no,x.applicant_name,x.department,x.subject].some(v=>String(v||'').toLowerCase().includes(q)));
    $('certificateArchiveList').innerHTML='<p class="muted">共 '+rows.length+' 份簽呈附帶證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">'+esc(x.document_no||'未編號')+'｜'+esc(x.applicant_name||'')+'｜'+esc(x.department||'')+'</div><div>'+esc(x.subject||'')+'｜上傳時間：'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載證照</a></div></article>').join('')||'<p class="muted">目前沒有簽呈附帶證照。</p>';
  }
  function renderStandaloneCertificates(){
    const q=($('standaloneCertificateSearch').value||'').trim().toLowerCase();
    const rows=standaloneCertificateRows.filter(x=>[x.file_name,x.uploader_name,x.uploader_employee_no,x.note].some(v=>String(v||'').toLowerCase().includes(q)));
    $('standaloneCertificateList').innerHTML='<p class="muted">共 '+rows.length+' 份獨立歸檔證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">上傳人：'+esc(x.uploader_name)+'（'+esc(x.uploader_employee_no)+'）｜'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div>'+esc(x.note||'無備註')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載</a><button class="danger" type="button" data-delete-certificate="'+x.id+'">刪除</button></div></article>').join('')||'<p class="muted">目前沒有獨立歸檔證照。</p>';
    $('standaloneCertificateList').querySelectorAll('[data-delete-certificate]').forEach(b=>b.addEventListener('click',()=>deleteStandaloneCertificate(b.dataset.deleteCertificate)));
  }
  async function loadCertificateArchive(){
    if(!(profile.role==='admin'||['JIN201001','JIN210823'].includes(profile.employee_no)))return;
    $('certificateArchiveList').innerHTML='<p class="muted">簽呈證照載入中…</p>';
    $('standaloneCertificateList').innerHTML='<p class="muted">獨立證照載入中…</p>';
    const [linked,standalone]=await Promise.all([
      client.from('general_approval_attachments').select('id,request_id,file_name,storage_path,created_at').eq('file_category','certificate').order('created_at',{ascending:false}),
      client.from('certificate_archive').select('*').order('created_at',{ascending:false})
    ]);
    if(linked.error){$('certificateArchiveList').textContent='簽呈證照讀取失敗：'+linked.error.message;return;}
    if(standalone.error){$('standaloneCertificateList').textContent='獨立證照讀取失敗：'+standalone.error.message;return;}
    const ids=[...new Set((linked.data||[]).map(x=>x.request_id))];
    let requests=[];
    if(ids.length){
      const result=await client.from('general_approvals').select('id,document_no,applicant_name,department,subject').in('id',ids);
      if(result.error){$('certificateArchiveList').textContent='簽呈資料讀取失敗：'+result.error.message;return;}
      requests=result.data||[];
    }
    const byId=new Map(requests.map(x=>[x.id,x]));
    certificateArchiveRows=[];
    for(const f of (linked.data||[])){
      const signed=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)certificateArchiveRows.push({...f,...(byId.get(f.request_id)||{}),signed_url:signed.data.signedUrl});
    }
    standaloneCertificateRows=[];
    for(const f of (standalone.data||[])){
      const signed=await client.storage.from('certificate-archive-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)standaloneCertificateRows.push({...f,signed_url:signed.data.signedUrl});
    }
    renderCertificateArchive();
    renderStandaloneCertificates();
  }
  async function uploadStandaloneCertificates(event){
    event.preventDefault();
    const files=[...$('standaloneCertificateFiles').files];
    const allowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(!files.length){say('standaloneCertificateMessage','請先選擇證照檔案。');return;}
    if(files.some(f=>!allowed.test(f.name))){say('standaloneCertificateMessage','僅支援 PDF 或圖片格式。');return;}
    if(files.some(f=>f.size>10*1024*1024)){say('standaloneCertificateMessage','單一檔案不可超過 10MB。');return;}
    say('standaloneCertificateMessage','正在上傳…');
    const errors=[];
    for(const file of files){
      const extension=(file.name.match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase()||'bin';
      const path=currentUser.id+'/'+crypto.randomUUID()+'.'+extension;
      const uploaded=await client.storage.from('certificate-archive-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){errors.push(file.name+'：'+uploaded.error.message);continue;}
      const saved=await client.from('certificate_archive').insert({uploader_user_id:currentUser.id,uploader_employee_no:profile.employee_no,uploader_name:profile.full_name,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,note:$('standaloneCertificateNote').value.trim()||null});
      if(saved.error){errors.push(file.name+'：資料登錄失敗 '+saved.error.message);await client.storage.from('certificate-archive-files').remove([path]);}
    }
    $('standaloneCertificateForm').reset();
    say('standaloneCertificateMessage',errors.length?'部分上傳失敗：'+errors.join('；'):'證照已上傳並歸檔。');
    await loadCertificateArchive();
  }
  async function deleteStandaloneCertificate(id){
    if(!confirm('確定刪除此筆獨立證照歸檔？'))return;
    const row=standaloneCertificateRows.find(x=>x.id===id);
    if(!row)return;
    const removed=await client.storage.from('certificate-archive-files').remove([row.storage_path]);
    if(removed.error){alert('檔案刪除失敗：'+removed.error.message);return;}
    const deleted=await client.from('certificate_archive').delete().eq('id',id);
    if(deleted.error){alert('資料刪除失敗：'+deleted.error.message);return;}
    await loadCertificateArchive();
  }

  async function reviewGeneralApproval(id,decision){
    const note=prompt(decision==='approved'?'請填寫簽核意見：':'請填寫退回原因及補充說明：');
    if(note===null)return;
    if(!note.trim()){alert('請填寫簽核意見／退回原因。');return;}
    const {error}=await client.rpc('review_general_approval',{p_request_id:id,p_decision:decision,p_note:note.trim()});
    if(error){alert('簽核處理失敗：'+error.message);return;}
    $('generalApprovalDetailDialog').close();\n    await Promise.all([loadGeneralApprovals(),loadGeneralApprovalInbox()]);alert(decision==='approved'?'已完成本階段簽核。':'已退回上一階段，並保留退回說明。');
  }
  async function resubmitGeneralApproval(id){
    const desc=$('general-resubmit-'+id).value.trim();
    if(!desc){alert('請補充申請內容後再重新送出。');return;}
    const {error}=await client.rpc('resubmit_general_approval',{p_request_id:id,p_description:desc});
    if(error){alert('重新送簽失敗：'+error.message);return;}
    await loadGeneralApprovals();alert('已補充並送往下一簽核階段。');
  }
  function printGeneralApprovalDraft(){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    const value=id=>$(id).value||'';
    const amount=value('generalApprovalAmount');
    const taxType=value('generalApprovalTaxType');
    const amountText=amount?'
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amountText)+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(amount).toLocaleString('zh-TW')+'元整（'+taxType+'）':'—';
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amount?Number(amount).toLocaleString('zh-TW')+' 元':'—')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(r.amount).toLocaleString('zh-TW')+'元整（'+esc(r.tax_type||'未註明')+'）')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject||'')+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" style="white-space:pre-wrap">'+esc(r.description||'')+'</td></tr></table><h3>附件及證照</h3><ul>'+(attachments.length?attachments.join(''):'<li>無附件</li>')+'</ul><h3>完整簽核歷程</h3><table class="detail-table"><thead><tr><th>日期時間</th><th>簽核人</th><th>處理動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+(history||'<tr><td colspan="4">尚無簽核歷程</td></tr>')+'</tbody></table>';
  }
  async function loadGeneralApprovalInbox(){
    const target=$('generalApprovalInboxList');
    if(!target)return;
    target.innerHTML='<p class="muted">一般簽核待辦載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').eq('status','pending').order('created_at',{ascending:false});
    if(error){target.textContent='一般簽核待辦讀取失敗：'+error.message;return;}
    const rows=(data||[]).filter(r=>canReviewGeneral(r));
    generalApprovalCache=data||[];
    target.innerHTML=rows.map(r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status pending">待簽核</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div></article>';
    }).join('')||'<p class="muted">目前沒有一般簽核待辦。</p>';
    target.querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    target.querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    target.querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    target.querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
  }

  async function loadLeaveAttachmentLinks(root, requestId=null) {
    const targets=requestId?[root]:Array.from(root.querySelectorAll('[data-leave-files]'));
    for(const target of targets){
      const id=requestId||target.dataset.leaveFiles;
      const {data,error}=await client.from('leave_request_attachments').select('file_name,storage_path').eq('request_id',id).order('created_at');
      if(error){target.textContent='附件讀取失敗';continue;}
      if(!data?.length){target.textContent='附件：無';continue;}
      const links=await Promise.all(data.map(async file=>{
        const {data:signed,error:signError}=await client.storage.from('leave-request-files').createSignedUrl(file.storage_path,3600);
        return signError?esc(file.file_name)+'（無法開啟）':'<a target="_blank" rel="noopener" href="'+esc(signed.signedUrl)+'">'+esc(file.file_name)+'</a>';
      }));
      target.innerHTML='附件：'+links.join('、');
    }
  }

  let allLeaveRecordsCache = [];
  async function loadAllLeaveRecords() {
    if(profile.role!=='admin') { $('allLeaveRecordsList').textContent='僅管理者可查看全公司請假紀錄。'; return; }
    $('allLeaveRecordsList').textContent='載入中…';
    const {data,error}=await client.from('leave_requests')
      .select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department,employee_no)')
      .order('start_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('allLeaveRecordsList').textContent='讀取失敗：'+error.message;return;}
    allLeaveRecordsCache=data||[];
    const departments=[...new Set(allLeaveRecordsCache.map(r=>r.employee_profiles?.department||r.department).filter(Boolean))].sort();
    const dept=$('leaveRecordDepartment');
    const previous=dept.value;
    dept.innerHTML='<option value="">全部部門</option>'+departments.map(d=>'<option value="'+esc(d)+'">'+esc(d)+'</option>').join('');
    if(departments.includes(previous)) dept.value=previous;
    renderAllLeaveRecords();
  }
  function getFilteredLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    return allLeaveRecordsCache.filter(r=>{
      const p=r.employee_profiles||{};
      const name=p.full_name||'', no=p.employee_no||r.employee_no||'', dept=p.department||r.department||'';
      if(from && r.start_date<from) return false;
      if(to && r.start_date>to) return false;
      if(department && dept!==department) return false;
      if(status && r.status!==status) return false;
      if(keyword && ![name,no,dept,r.leave_type,r.reason].some(v=>String(v||'').toLowerCase().includes(keyword))) return false;
      return true;
    });
  }
  function exportLeaveRecordsExcel() {
    if(profile?.role!=='admin'){alert('僅管理者可匯出全公司請假報表。');return;}
    if(!window.XLSX){alert('Excel 元件尚未載入，請重新整理後再試。');return;}
    const rows=getFilteredLeaveRecords();
    const statusLabel=r=>{
      if(String(r.cancellation_status||'').startsWith('pending_cancel_')) return ({pending_cancel_supervisor:'待主管簽核取消',pending_cancel_admin:'待管理者簽核取消',pending_cancel_executive:'待經營管理層簽核取消'}[r.cancellation_status]||r.cancellation_status);
      if(r.cancellation_status==='cancelled') return '已取消';
      if(r.cancellation_status==='cancel_rejected') return '取消未核准';
      return statusText(r.status);
    };
    const data=rows.map(r=>{
      const p=r.employee_profiles||{};
      return {
        '員工編號':p.employee_no||r.employee_no||'',
        '員工姓名':p.full_name||'',
        '部門':p.department||r.department||'',
        '假別':r.leave_type||'',
        '開始日期':r.start_date||'',
        '開始時間':r.start_time||'',
        '結束日期':r.end_date||'',
        '結束時間':r.end_time||'',
        '請假時數':Number(r.hours||0),
        '請假事由':r.reason||'',
        '職務代理人':r.delegate_name||'',
        '簽核狀態':statusLabel(r),
        '主管簽核日期':r.supervisor_reviewed_at||'',
        '管理者簽核日期':r.admin_reviewed_at||'',
        '經營管理層簽核日期':r.executive_reviewed_at||'',
        '申請日期':r.created_at?new Date(r.created_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'',
        '取消申請原因':r.cancellation_reason||''
      };
    });
    const ws=XLSX.utils.json_to_sheet(data);
    ws['!cols']=[{wch:16},{wch:14},{wch:16},{wch:12},{wch:13},{wch:11},{wch:13},{wch:11},{wch:12},{wch:32},{wch:18},{wch:22},{wch:22},{wch:22},{wch:24},{wch:22},{wch:30}];
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,ws,'請假紀錄');
    const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    XLSX.writeFile(wb,'今絢企業_請假報表_'+today+'.xlsx');
  }

  function renderAllLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    const rows=getFilteredLeaveRecords();
    $('allLeaveRecordsCount').textContent='共 '+rows.length+' 筆（全部 '+allLeaveRecordsCache.length+' 筆）';
    $('allLeaveRecordsList').innerHTML=rows.map(r=>{
      const p=r.employee_profiles||{};
      return '<div class="request-row"><div><b>'+esc(p.full_name||'員工')+'（'+esc(p.employee_no||r.employee_no||'')+'）</b><div class="muted">'+esc(p.department||r.department||'')+'｜'+esc(r.leave_type)+'</div><div class="muted">'+dateText(r.start_date)+' ～ '+dateText(r.end_date)+'</div><div class="muted leave-files" data-leave-files="'+r.id+'">附件載入中…</div></div><div>'+esc(r.hours)+' 小時</div><div><span class="status '+statusClass(r.status)+'">'+statusText(r.status)+'</span><div class="muted">'+esc(r.reason||'')+'</div></div><div class="muted">申請：'+(r.created_at?new Date(r.created_at).toLocaleDateString('zh-TW'):'—')+'</div></div>';
    }).join('')||'<p class="muted">沒有符合條件的請假紀錄。</p>';
    loadLeaveAttachmentLinks($('allLeaveRecordsList'));
  }

  async function loadLeaveBalanceStats() {
    $('leaveBalanceList').innerHTML='<p class="muted">統計資料載入中…</p>';
    const {data:people,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,department,is_active')
      .order('department').order('employee_no');
    if(error){$('leaveBalanceList').textContent='讀取員工資料失敗：'+error.message;return;}
    const ids=(people||[]).map(p=>p.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('leaveBalanceList').textContent='讀取特休異動紀錄失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    const active=(people||[]).filter(p=>p.is_active);
    const activeTotal=active.reduce((sum,p)=>sum+(totals[p.user_id]||0),0);
    $('leaveBalanceCount').textContent='在職員工 '+active.length+' 位';
    $('leaveBalanceTotal').textContent=activeTotal.toFixed(1).replace(/\.0$/,'');
    $('leaveBalanceList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">餘額依特休異動紀錄加總，包含年度給假、扣抵、調整及返還。</span><div><label style="display:inline-flex;align-items:center;gap:7px;margin:0 12px 0 0;font-weight:500"><input id="showInactiveLeaveBalances" type="checkbox" style="width:auto" ${includeInactiveLeaveBalances?'checked':''}>顯示停用員工</label><button class="secondary" id="refreshLeaveBalance" type="button">重新統計</button></div></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>目前剩餘特休</th><th>在職狀態</th></tr></thead>
        <tbody>${(people||[]).filter(p=>includeInactiveLeaveBalances||p.is_active).map(p=>`<tr>
          <td>${esc(p.employee_no)}</td><td><b>${esc(p.full_name)}</b></td><td>${esc(p.department||'—')}</td>
          <td><b>${(totals[p.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${p.is_active?'approved':'rejected'}">${p.is_active?'在職':'停用'}</span></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
    $('refreshLeaveBalance').addEventListener('click',loadLeaveBalanceStats);
    $('showInactiveLeaveBalances').addEventListener('change',e=>{includeInactiveLeaveBalances=e.target.checked;loadLeaveBalanceStats();});
  }

  async function loadEmployees() {
    const syncResult=await client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}});
    if(syncResult.error||syncResult.data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',syncResult.error||syncResult.data);
    const {data,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,job_title,department,hire_date,role,is_active')
      .order('department').order('employee_no');
    if(error){$('employeeList').textContent='讀取失敗：'+error.message;return;}
    employeeCache=data||[];
    const ids=employeeCache.map(e=>e.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('employeeList').textContent='讀取特休餘額失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    $('employeeList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">共 ${employeeCache.length} 位員工｜特休餘額依異動紀錄加總</span><button class="primary" id="addEmployeeButton">＋ 新增員工</button></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工</th><th>部門／職稱</th><th>權限</th><th>特休餘額</th><th>狀態</th><th>管理操作</th></tr></thead>
        <tbody>${employeeCache.map(e=>`<tr>
          <td><b>${esc(e.full_name)}</b><small>${esc(e.employee_no)}</small></td>
          <td>${esc(e.department)}<small>${esc(e.job_title||'—')}</small></td>
          <td>${esc(({admin:'管理者',department_manager:'部門主管',employee:'一般員工'})[e.role]||e.role)}</td>
          <td><b>${(totals[e.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${e.is_active?'approved':'rejected'}">${e.is_active?'在職':'停用'}</span></td>
          <td><div class="employee-actions">
            <button class="secondary" data-employee-edit="${e.user_id}">修改</button>
            <button class="secondary" data-employee-balance="${e.user_id}">調整特休</button>
            <button class="secondary" data-employee-reset-password="${e.user_id}">重設密碼</button>
            <button class="${e.is_active?'danger':'secondary'}" data-employee-toggle="${e.user_id}">${e.is_active?'停用':'恢復'}</button>
          </div></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
  }
  const taipeiDate = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const taipeiDateTime = (value) => value ? new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)) : '—';

  async function loadOvertime() {
    const month=$('overtimeMonth').value||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}).slice(0,7);
    $('overtimeMonth').value=month;
    const start=month+'-01';
    const end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    $('overtimeList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('overtime_requests').select('*').gte('overtime_date',start).lt('overtime_date',end).order('overtime_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('overtimeList').textContent='讀取加班紀錄失敗：'+error.message;return;}
    const rows=data||[];
    const approved=rows.filter(x=>x.status==='approved');
    const total=approved.reduce((n,x)=>n+Number(x.hours||0),0);
    const mine=approved.filter(x=>x.user_id===currentUser.id).reduce((n,x)=>n+Number(x.hours||0),0);
    $('overtimeCompanyTotal').textContent=profile.role==='admin'?total.toFixed(1):'—';
    $('overtimeMyTotal').textContent=mine.toFixed(1);
    $('overtimeCount').textContent=rows.length+' 筆';
    const canSeeTeam=profile.role==='admin'||profile.role==='department_manager';
    const employeeTotals={};
    approved.forEach(r=>{
      const key=r.employee_no||r.user_id;
      if(!employeeTotals[key]) employeeTotals[key]={employee_no:r.employee_no||'',name:r.employee_name||'',department:r.department||'',hours:0,count:0};
      employeeTotals[key].hours+=Number(r.hours||0);
      employeeTotals[key].count+=1;
    });
    const summaryRows=Object.values(employeeTotals).sort((x,y)=>y.hours-x.hours);
    $('overtimeEmployeeSummary').innerHTML=canSeeTeam
      ? (summaryRows.length
        ? '<div class="table-wrap"><table><thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>本月核准加班合計</th><th>核准筆數</th></tr></thead><tbody>'+summaryRows.map(x=>'<tr><td>'+esc(x.employee_no)+'</td><td>'+esc(x.name)+'</td><td>'+esc(x.department)+'</td><td><b>'+x.hours.toFixed(2)+' 小時</b></td><td>'+x.count+'</td></tr>').join('')+'</tbody></table></div>'
        : '<p class="muted">本月份尚無已核准的加班紀錄。</p>')
      : '<p class="muted">個人加班合計：'+mine.toFixed(2)+' 小時。</p>';
    $('overtimeList').innerHTML=rows.map(r=>{
      const status={pending_admin:'待管理者核准',approved:'已核准',rejected:'未核准'}[r.status]||r.status;
      const actions=profile.role==='admin'&&r.status==='pending_admin'?'<div class="row-actions"><button class="primary" data-overtime-review="approved" data-id="'+r.id+'">核准</button><button class="danger" data-overtime-review="rejected" data-id="'+r.id+'">不核准</button></div>':'';
      return '<div class="request-row"><div><b>'+esc(r.employee_name)+'｜'+esc(r.employee_no)+'</b><div class="muted">'+esc(r.department)+'｜'+dateText(r.overtime_date)+' '+String(r.start_time).slice(0,5)+'～'+String(r.end_time).slice(0,5)+'</div><div class="muted">'+esc(r.reason)+'</div>'+(r.review_note?'<div class="muted">簽核意見：'+esc(r.review_note)+'</div>':'')+'</div><div><b>'+Number(r.hours).toFixed(2)+' 小時</b></div><div><span class="status '+(r.status==='approved'?'approved':r.status==='rejected'?'rejected':'pending')+'">'+status+'</span></div><div>'+actions+'</div></div>';
    }).join('')||'<p class="muted">本月份尚無加班申請紀錄。</p>';
  }
  $('overtimeForm').addEventListener('submit',async e=>{
    e.preventDefault();
    say('overtimeMessage','送出中…');
    const payload={user_id:currentUser.id,overtime_date:$('overtimeDate').value,start_time:$('overtimeStart').value,end_time:$('overtimeEnd').value,reason:$('overtimeReason').value.trim()};
    if(!payload.overtime_date||!payload.start_time||!payload.end_time||!payload.reason){say('overtimeMessage','請完整填寫加班日期、時間及原因。');return;}
    if(payload.end_time<=payload.start_time){say('overtimeMessage','結束時間必須晚於開始時間；跨日加班請分開申請。');return;}
    const {error}=await client.from('overtime_requests').insert(payload);
    if(error){say('overtimeMessage','送出失敗：'+error.message);return;}
    $('overtimeForm').reset();say('overtimeMessage','加班申請已送出，等待管理者核准。',true);await loadOvertime();
  });
  $('overtimeMonth').addEventListener('change',loadOvertime);
  $('overtimeList').addEventListener('click',async e=>{
    const b=e.target.closest('[data-overtime-review]');
    if(!b)return;
    if(profile.role!=='admin'){alert('僅管理者可以核准加班申請。');return;}
    const note=prompt('簽核意見（可留空）：')||'';
    b.disabled=true;
    const {error}=await client.rpc('review_overtime_request',{p_request_id:b.dataset.id,p_decision:b.dataset.overtimeReview,p_review_note:note});
    if(error){alert('簽核失敗：'+error.message);b.disabled=false;return;}
    await loadOvertime();
  });

  async function loadAttendance() {
    const today=taipeiDate();
    $('attendanceToday').textContent=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'long',day:'numeric',weekday:'long'}).format(new Date());
    $('attendanceMonthFilter').value=$('attendanceMonthFilter').value||today.slice(0,7);
    const month=$('attendanceMonthFilter').value;
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    const {data:mine,error:mineError}=await client.from('attendance_records').select('*').eq('user_id',currentUser.id).gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false});
    if(mineError){$('myAttendanceList').textContent='讀取失敗：'+mineError.message;return;}
    const todayRecord=(mine||[]).find(r=>r.work_date===today);
    $('attendanceStatus').textContent=!todayRecord?'尚未上班打卡':todayRecord.check_out_at?'已完成今日上下班打卡':'已上班打卡，尚未下班';
    $('clockInButton').disabled=!!todayRecord;
    $('clockOutButton').disabled=!todayRecord||!!todayRecord.check_out_at;
    $('myAttendanceList').innerHTML=(mine||[]).map(r=>`<div class="attendance-row"><div><b>${dateText(r.work_date)}</b><small>${r.work_date===today?'今日':''}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`).join('')||'<p class="muted">目前沒有打卡紀錄。</p>';
    const canViewTeam=['admin','department_manager'].includes(profile.role);
    $('attendanceAdminSection').classList.toggle('hidden',!canViewTeam);
    if(canViewTeam) await loadTeamAttendance();
  }
  async function loadTeamAttendance() {
    const month=$('attendanceMonthFilter').value||taipeiDate().slice(0,7);
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    let query=client.from('attendance_records').select('*').gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false}).order('department').order('employee_no');
    if(profile.role==='department_manager') query=query.eq('department',profile.department);
    const [{data:records,error},{data:people, error:peopleError}]=await Promise.all([
      query,
      client.from('employee_profiles').select('user_id,full_name,employee_no,department')
    ]);
    if(error||peopleError){$('attendanceTeamList').textContent='讀取失敗：'+(error||peopleError).message;return;}
    const byId=Object.fromEntries((people||[]).map(p=>[p.user_id,p]));
    $('attendanceTeamList').innerHTML=(records||[]).map(r=>{
      const person=byId[r.user_id]||{};
      return `<div class="attendance-row"><div><b>${esc(person.full_name||r.employee_no)}</b><small>${esc(r.employee_no)}｜${esc(r.department)}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`;
    }).join('')||'<p class="muted">該日期尚無打卡紀錄。</p>';
  }
  function previousTaipeiMonth(){const d=new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Taipei'}));d.setDate(1);d.setMonth(d.getMonth()-1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');}
  function archiveMonthRange(month){const a=month.split('-').map(Number);return {start:month+'-01',end:new Date(Date.UTC(a[0],a[1],1)).toISOString().slice(0,10)};}
  function archiveTaipeiTime(v){return v?new Date(v).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'';}
  async function loadAttendanceArchive(){
    if(profile?.role!=='admin'){goto('overview');return;}
    if(!$('attendanceArchiveMonth').value)$('attendanceArchiveMonth').value=previousTaipeiMonth();
    const month=$('attendanceArchiveMonth').value,range=archiveMonthRange(month);
    const nowMonth=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
    if(month>=nowMonth){say('attendanceArchiveMessage','只能歸檔已結束的月份，請選擇上個月或更早月份。');$('downloadAttendanceArchive').disabled=true;return;}
    $('downloadAttendanceArchive').disabled=true;$('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage','正在整理全體員工出勤資料…');
    const [pr,lr]=await Promise.all([client.from('employee_profiles').select('user_id,employee_no,full_name,department,is_active').eq('is_active',true).order('department').order('employee_no'),client.from('attendance_archive_logs').select('*').order('archive_month',{ascending:false})]);
    if(pr.error||lr.error){say('attendanceArchiveMessage','讀取歸檔資料失敗：'+(pr.error||lr.error).message);return;}
    const records=[];for(let offset=0;;offset+=1000){const r=await client.from('attendance_records').select('*').gte('work_date',range.start).lt('work_date',range.end).order('work_date').order('employee_no').range(offset,offset+999);if(r.error){say('attendanceArchiveMessage','讀取打卡紀錄失敗：'+r.error.message);return;}records.push(...(r.data||[]));if(!r.data||r.data.length<1000)break;}
    const people=pr.data||[],byId=Object.fromEntries(people.map(p=>[p.user_id,p]));
    const rows=records.map(r=>{const p=byId[r.user_id]||{},a=[];if(!r.check_in_at)a.push('缺少上班打卡');if(!r.check_out_at)a.push('缺少下班打卡');return {'員工編號':r.employee_no||p.employee_no||'','員工姓名':p.full_name||'','部門':r.department||p.department||'','出勤日期':r.work_date||'','上班打卡時間':archiveTaipeiTime(r.check_in_at),'下班打卡時間':archiveTaipeiTime(r.check_out_at),'上班GPS緯度':r.check_in_latitude??'','上班GPS經度':r.check_in_longitude??'','上班定位精度(公尺)':r.check_in_accuracy??'','上班距公司距離(公尺)':r.check_in_distance_m??'','下班GPS緯度':r.check_out_latitude??'','下班GPS經度':r.check_out_longitude??'','下班定位精度(公尺)':r.check_out_accuracy??'','下班距公司距離(公尺)':r.check_out_distance_m??'','異常提示':a.join('；')};});
    const sm=new Map(people.map(p=>[p.employee_no,{'員工編號':p.employee_no,'員工姓名':p.full_name,'部門':p.department,'出勤紀錄天數':0,'缺少上班打卡':0,'缺少下班打卡':0,'完整打卡天數':0}]));
    records.forEach(r=>{const p=byId[r.user_id],s=p&&sm.get(p.employee_no);if(!s)return;s['出勤紀錄天數']++;if(!r.check_in_at)s['缺少上班打卡']++;if(!r.check_out_at)s['缺少下班打卡']++;if(r.check_in_at&&r.check_out_at)s['完整打卡天數']++;});
    const done=(lr.data||[]).find(x=>String(x.archive_month).slice(0,7)===month);attendanceArchiveCache={month,rows,summary:[...sm.values()],people,done};attendanceArchiveConfirmed=false;
    $('attendanceArchiveRows').textContent=String(rows.length);$('attendanceArchiveEmployees').textContent=String(people.length);$('attendanceArchiveAnomalies').textContent=String(rows.filter(x=>x['異常提示']).length);$('attendanceArchiveStatus').value=done?'已確認歸檔｜'+archiveTaipeiTime(done.confirmed_at):'尚未確認歸檔';$('downloadAttendanceArchive').disabled=false;
    $('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage',done?'此月份已有歸檔確認紀錄；仍可重新下載備份。':'資料整理完成。請下載 Excel 並確認已存入指定硬碟及資料夾。',true);
    $('attendanceArchiveHistory').innerHTML=(lr.data||[]).map(x=>'<div class="request-row"><div><b>'+esc(String(x.archive_month).slice(0,7))+'</b><small>'+esc(x.file_name)+'</small></div><div>'+Number(x.row_count)+' 筆紀錄</div><div>'+esc(x.confirmed_employee_no)+'</div><div><span class="status approved">已確認</span></div></div>').join('')||'<p class="muted">尚無已確認的歸檔月份。</p>';
  }
  async function downloadAttendanceArchive(){if(!attendanceArchiveCache||!window.XLSX){say('attendanceArchiveMessage','Excel 模組尚未載入或資料尚未整理完成。');return;}const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',wb=XLSX.utils.book_new(),d=XLSX.utils.json_to_sheet(c.rows),s=XLSX.utils.json_to_sheet(c.summary);d['!cols']=[{wch:14},{wch:12},{wch:14},{wch:14},{wch:22},{wch:22},{wch:15},{wch:15},{wch:18},{wch:20},{wch:15},{wch:15},{wch:18},{wch:20},{wch:24}];XLSX.utils.book_append_sheet(wb,d,'每日打卡明細');XLSX.utils.book_append_sheet(wb,s,'員工月統計');try{const bytes=XLSX.write(wb,{bookType:'xlsx',type:'array'}),blob=new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});if(window.showSaveFilePicker){const handle=await window.showSaveFilePicker({suggestedName:name,types:[{description:'Excel 活頁簿',accept:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['.xlsx']}}]});const writable=await handle.createWritable();await writable.write(blob);await writable.close();}else{XLSX.writeFile(wb,name);}attendanceArchiveConfirmed=true;$('confirmAttendanceArchive').disabled=!!c.done;say('attendanceArchiveMessage',window.showSaveFilePicker?'檔案已儲存。請確認位置無誤後，再按「我已儲存檔案，確認完成歸檔」。':'已啟動 Excel 下載。請在瀏覽器下載設定中選擇儲存位置，確認檔案已存妥後再按「我已儲存檔案，確認完成歸檔」。',true);}catch(e){if(e&&e.name==='AbortError'){say('attendanceArchiveMessage','您已取消儲存，尚未完成下載或歸檔。');return;}say('attendanceArchiveMessage','Excel 儲存失敗：'+(e.message||e));}}
  async function confirmAttendanceArchive(){if(!attendanceArchiveCache||!attendanceArchiveConfirmed){say('attendanceArchiveMessage','請先下載 Excel，並確認檔案已儲存完成。');return;}if(attendanceArchiveCache.done){say('attendanceArchiveMessage','此月份已經確認歸檔，不需重複登記。',true);return;}if(!confirm('請再次確認 Excel 檔案已儲存至指定硬碟及資料夾。確認後將登記本月份已完成歸檔。'))return;const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',r=await client.from('attendance_archive_logs').insert({archive_month:c.month+'-01',file_name:name,row_count:c.rows.length,employee_count:c.people.length,confirmed_by:currentUser.id,confirmed_employee_no:profile.employee_no});if(r.error){say('attendanceArchiveMessage','歸檔確認登記失敗：'+r.error.message);return;}say('attendanceArchiveMessage','已完成本月份歸檔確認。系統只記錄確認資訊，不會刪除原始打卡資料。',true);await loadAttendanceArchive();}
  function getPunchLocation() {
    return new Promise((resolve,reject)=>{
      if(!navigator.geolocation){reject(new Error('此裝置或瀏覽器不支援 GPS 定位，無法打卡。'));return;}
      navigator.geolocation.getCurrentPosition(
        position=>{
          const {latitude,longitude,accuracy}=position.coords;
          if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||!Number.isFinite(accuracy)){
            reject(new Error('無法取得有效 GPS 座標，請確認定位功能後重試。'));return;
          }
          resolve({p_latitude:latitude,p_longitude:longitude,p_accuracy:accuracy});
        },
        error=>{
          const messages={
            1:'您尚未允許定位權限，請在瀏覽器設定允許此網站使用位置後再打卡。',
            2:'目前無法取得 GPS 位置，請確認裝置定位已開啟並移至訊號較佳處。',
            3:'GPS 定位逾時，請稍後重試。'
          };
          reject(new Error(messages[error.code]||'GPS 定位失敗，無法打卡。'));
        },
        {enableHighAccuracy:true,timeout:20000,maximumAge:0}
      );
    });
  }
  async function clockAction(action) {
    const button=$(action==='clock_in'?'clockInButton':'clockOutButton');
    button.disabled=true;
    try {
      const location=await getPunchLocation();
      const {error}=await client.rpc(action,location);
      if(error) throw error;
      alert(action==='clock_in'?'上班打卡成功。':'下班打卡成功。');
    } catch(error) {
      alert('打卡失敗：'+(error.message||'請確認定位權限及公司打卡範圍。'));
    } finally {
      await loadAttendance();
    }
  }
  $('clockInButton').addEventListener('click',()=>clockAction('clock_in'));
  $('clockOutButton').addEventListener('click',()=>clockAction('clock_out'));
  $('attendanceRefreshButton').addEventListener('click',loadTeamAttendance);
  $('attendanceMonthFilter').addEventListener('change',loadAttendance);
  function openEmployeeEdit(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('employeeEditUserId').value=e.user_id;
    $('employeeEditNo').value=e.employee_no;
    $('employeeEditName').value=e.full_name;
    $('employeeEditTitle').value=e.job_title||'';
    $('employeeEditDepartment').value=e.department;
    $('employeeEditHireDate').value=e.hire_date||'';
    $('employeeEditRole').value=e.role;
    $('employeeEditMessage').textContent='';
    $('employeeEditDialog').showModal();
  }
  function openEmployeeBalance(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('balanceEmployeeId').value=e.user_id;
    $('balanceEmployeeName').textContent=e.full_name+'（'+e.employee_no+'）';
    $('balanceHours').value='';
    $('balanceNote').value='';
    $('balanceMessage').textContent='';
    $('employeeBalanceDialog').showModal();
  }
  async function saveEmployeeEdit(ev) {
    ev.preventDefault();
    const id=$('employeeEditUserId').value;
    const payload={full_name:$('employeeEditName').value.trim(),job_title:$('employeeEditTitle').value.trim(),
      department:$('employeeEditDepartment').value.trim(),hire_date:$('employeeEditHireDate').value||null,
      role:$('employeeEditRole').value,updated_at:new Date().toISOString()};
    if(!payload.full_name||!payload.department){say('employeeEditMessage','姓名及部門不可空白。');return;}
    if(id===currentUser.id && (!profile.is_active || payload.role!=='admin')){say('employeeEditMessage','不可停用自己或移除自己的管理者權限。');return;}
    const {error}=await client.from('employee_profiles').update(payload).eq('user_id',id);
    if(error){say('employeeEditMessage','儲存失敗：'+error.message);return;}
    $('employeeEditDialog').close(); await loadEmployees();
    if(id===currentUser.id){await loadProfile();}
  }
  async function saveEmployeeBalance(ev) {
    ev.preventDefault();
    const id=$('balanceEmployeeId').value, hours=Number($('balanceHours').value), note=$('balanceNote').value.trim();
    if(!Number.isFinite(hours)||hours===0||!note){say('balanceMessage','請輸入非 0 時數及異動原因。');return;}
    const {error}=await client.rpc('adjust_employee_leave_balance',{p_employee_user_id:id,p_hours:hours,p_note:note});
    if(error){say('balanceMessage','調整失敗：'+error.message);return;}
    $('employeeBalanceDialog').close(); await loadEmployees();
  }
  async function toggleEmployee(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    if(id===currentUser.id){alert('為避免管理者將自己停用，不能在此操作自己的帳號。');return;}
    const action=e.is_active?'停用':'恢復';
    if(!confirm(`確定要${action}「${e.full_name}」嗎？`))return;
    const {data,error}=await client.functions.invoke('manage-employee-status',{body:{user_id:id,active:!e.is_active}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try{const response=error.context;if(response&&typeof response.clone==='function'){const body=await response.clone().json();detail=body?.error||detail;}}catch(_){}
      alert(action+'失敗：'+detail);
      await loadEmployees();
      return;
    }
    if(data?.success!==true){alert(action+'失敗：'+(data?.error||'伺服器未確認操作結果'));return;}
    alert('已'+action+'「'+e.full_name+'」的帳號。'+(!e.is_active?'該員工必須重新登入才能使用系統。':''));
    await loadEmployees();
  }
  $('employeeList').addEventListener('click',e=>{
    if(e.target.closest('#addEmployeeButton')) { openAddEmployee(); return; }
    const edit=e.target.closest('[data-employee-edit]');
    const balance=e.target.closest('[data-employee-balance]');
    const toggle=e.target.closest('[data-employee-toggle]');
    const reset=e.target.closest('[data-employee-reset-password]');
    if(edit)openEmployeeEdit(edit.dataset.employeeEdit);
    if(balance)openEmployeeBalance(balance.dataset.employeeBalance);
    if(toggle)toggleEmployee(toggle.dataset.employeeToggle);
    if(reset)resetEmployeePassword(reset.dataset.employeeResetPassword);
  });
  async function resetEmployeePassword(id) {
    const employee=employeeCache.find(x=>x.user_id===id); if(!employee)return;
    if(id===currentUser.id){alert('不能透過此功能重設自己的密碼。');return;}
    if(!confirm('確定將「'+employee.full_name+'」的初始密碼重設為員工編號「'+employee.employee_no+'」嗎？重設後首次登入會要求修改密碼。'))return;
    const {data,error}=await client.functions.invoke('reset-employee-password',{body:{user_id:id}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try {
        const response=error.context;
        if(response && typeof response.clone==='function'){
          const body=await response.clone().json();
          detail=body?.error ? body.error+(body.reason?'\n原因：'+body.reason:'')+(body.role?'\n目前權限：'+body.role:'')+(body.is_active!==undefined?'\n帳號啟用狀態：'+body.is_active:'') : JSON.stringify(body);
        }
      } catch {}
      alert('密碼重設失敗：\n'+detail);
      return;
    }
    const confirmedName=data?.fullName||data?.full_name||employee.full_name;
    const confirmedNo=data?.employeeNo||data?.employee_no||employee.employee_no;
    if(data?.success!==true){alert('密碼重設尚未完成，請勿交付初始密碼。\n'+(data?.error||'請稍後再試'));return;}
    alert('密碼已成功重設。\n員工：'+confirmedName+'\n登入帳號：'+confirmedNo.toLowerCase()+'@jinshiuan.local\n初始密碼：'+confirmedNo+'\n請員工首次登入後立即修改密碼。');
  }
  function openAddEmployee() {
    $('addEmployeeForm').reset();
    $('newEmployeeLeave').value='0';
    $('addEmployeeMessage').textContent='';
    $('addEmployeeDialog').showModal();
  }
  async function saveNewEmployee(ev) {
    ev.preventDefault();
    const payload={
      employee_no:$('newEmployeeNo').value.trim().toUpperCase(),
      full_name:$('newEmployeeName').value.trim(),
      job_title:$('newEmployeeTitle').value.trim(),
      department:$('newEmployeeDepartment').value.trim(),
      hire_date:$('newEmployeeHireDate').value||null,
      role:$('newEmployeeRole').value,
      initial_leave_hours:Number($('newEmployeeLeave').value||0)
    };
    if(!/^[A-Z0-9-]{4,30}$/.test(payload.employee_no)){say('addEmployeeMessage','員工編號請使用 4～30 位英文字母、數字或連字號。');return;}
    if(!payload.full_name||!payload.department){say('addEmployeeMessage','姓名及部門不可空白。');return;}
    if(!Number.isFinite(payload.initial_leave_hours)||payload.initial_leave_hours<0){say('addEmployeeMessage','初始特休時數不可小於 0。');return;}
    const button=$('saveNewEmployee');
    button.disabled=true; button.textContent='建立中…';
    const {data,error}=await client.functions.invoke('create-employee',{body:payload});
    button.disabled=false; button.textContent='建立員工帳號';
    if(error){say('addEmployeeMessage','建立失敗：'+(data?.error||error.message));return;}
    $('addEmployeeDialog').close();
    alert('員工建立成功！\n登入帳號：'+data.account+'\n初始密碼：'+data.initialPassword+'\n請妥善交付員工，首次登入必須修改密碼。');
    await loadEmployees();
  }
  $('employeeEditForm').addEventListener('submit',saveEmployeeEdit);
  $('addEmployeeForm').addEventListener('submit',saveNewEmployee);
  $('cancelAddEmployee').addEventListener('click',()=>$('addEmployeeDialog').close());
  $('employeeBalanceForm').addEventListener('submit',saveEmployeeBalance);
  $('cancelEmployeeEdit').addEventListener('click',()=>$('employeeEditDialog').close());
  $('cancelEmployeeBalance').addEventListener('click',()=>$('employeeBalanceDialog').close());
  let reviewingCancellation=false;
  async function requestCancellation(id) {
    const reason=prompt('請填寫取消原因：');
    if(reason===null) return;
    if(!reason.trim()){alert('請填寫取消原因。');return;}
    const {error}=await client.rpc('request_leave_cancellation',{p_request_id:id,p_reason:reason.trim()});
    if(error){alert('取消申請失敗：'+error.message);return;}
    await loadRequests();
    await loadOverview();
    alert('取消申請已送出。尚未核准的假單會直接取消；已核准假單將依原簽核流程審核。');
  }
  async function openReview(id) {
    const {data,error}=await client.from('leave_requests').select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department)').eq('id',id).single();
    if(error){alert(error.message);return;}
    reviewingCancellation=String(data.cancellation_status||'').startsWith('pending_cancel_');
    reviewStage=data.status;
    $('reviewRequestId').value=id;
    $('reviewTitle').textContent=(data.employee_profiles?.full_name||'員工')+'｜'+data.leave_type+'｜'+data.hours+' 小時'+(reviewingCancellation?'｜取消申請':'');
    $('reviewNote').value='';
    const attachmentBox=$('reviewLeaveAttachments');
    if(attachmentBox){attachmentBox.innerHTML='<span class="muted">附件載入中…</span>';loadLeaveAttachmentLinks(attachmentBox,id);}
    $('reviewDialog').showModal();
  }
  async function submitReview(decision) {
    const id=$('reviewRequestId').value;
    const rpcName=reviewingCancellation?'review_leave_cancellation':'review_leave_request';
    const {error}=await client.rpc(rpcName,{p_request_id:id,p_decision:decision,p_review_note:$('reviewNote').value||''});
    if(error){say('reviewMessage','處理失敗：'+error.message);return;}
    $('reviewDialog').close();
    await loadApprovals();
    await loadOverview();
  }

  let generalApprovalCache=[];
  const generalStageLabel={supervisor:'部門主管簽核',admin:'管理者簽核',executive:'經營管理簽核',applicant:'待申請人補充',completed:'已結案'};
  function isGeneralSupervisor(r){return (profile.role==='department_manager'&&profile.department===r.department)||(profile.role==='admin'&&r.department==='業務部'&&!['JIN201001','JIN210823'].includes(profile.employee_no));}
  function canReviewGeneral(r){
    if(r.status!=='pending') return false;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    if(r.current_stage==='executive') return ['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  function canResubmitGeneral(r){
    if(r.status!=='returned') return false;
    if(r.current_stage==='applicant') return r.applicant_user_id===currentUser.id;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  async function loadGeneralApprovalNumbers(){
    const select=$('generalApprovalNo');
    const previous=select.value;
    select.innerHTML='<option value="">請選擇簽呈單號</option>';
    const {data:usedData,error}=await client.rpc('get_used_general_approval_numbers');
    if(error){select.innerHTML='<option value="">單號載入失敗：'+esc(error.message)+'</option>';return;}
    const used=new Set(usedData||[]);
    for(let n=1;n<=9999;n++){
      const no='JIS-2027'+String(n).padStart(4,'0');
      const option=document.createElement('option');
      option.value=no;
      option.textContent=used.has(no)?no+'（已使用）':no;
      if(used.has(no)){option.disabled=true;option.style.backgroundColor='#111';option.style.color='#fff';}
      select.appendChild(option);
    }
    if(previous&&!used.has(previous))select.value=previous;
  }
  async function loadGeneralApprovals(){
    await loadGeneralApprovalNumbers();
    $('generalApprovalDate').value=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    $('generalApprovalApplicant').value=profile.full_name;
    $('generalApprovalDepartment').value=profile.department;
    $('generalApprovalList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').order('created_at',{ascending:false});
    if(error){$('generalApprovalList').textContent='讀取失敗：'+error.message;return;}
    generalApprovalCache=data||[];
    const completed=generalApprovalCache.filter(r=>r.status==='approved');
    const own=generalApprovalCache.filter(r=>r.applicant_user_id===currentUser.id&&r.status!=='approved');
    const inbox=generalApprovalCache.filter(r=>r.applicant_user_id!==currentUser.id&&(canReviewGeneral(r)||canResubmitGeneral(r)));
    const renderCard=r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      const status=r.status==='approved'?'已核准結案':r.status==='returned'?'已退回補充':'簽核中';
      const buttons=canReviewGeneral(r)?'<div class="row-actions"><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div>':'';
      const resubmit=canResubmitGeneral(r)?'<label>補充內容<textarea id="general-resubmit-'+r.id+'" rows="3">'+esc(r.description)+'</textarea></label><button class="primary" data-general-resubmit="'+r.id+'">補充後重新送簽</button>':'';
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status '+(r.status==='approved'?'approved':'pending')+'">'+status+'</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div data-general-files="'+r.id+'">附件載入中…</div><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button></div>'+buttons+resubmit+'<details style="margin-top:10px"><summary>查看簽核歷程</summary><div class="muted" data-general-logs="'+r.id+'">載入中…</div></details></article>';
    };
    $('generalApprovalList').innerHTML='<h3>待我簽核（'+inbox.length+'）</h3>'+(inbox.map(renderCard).join('')||'<p class="muted">目前沒有待簽核案件。</p>')+'<hr><h3>我的申請（'+own.length+'）</h3>'+(own.map(renderCard).join('')||'<p class="muted">尚無申請紀錄。</p>')+'<hr><h3>已完成簽核紀錄（'+completed.length+'）</h3><p class="muted">以下為目前帳號依系統權限可查閱的已核准結案案件；可開啟簽核歷程或列印完整簽核單。</p>'+(completed.map(renderCard).join('')||'<p class="muted">目前尚無已完成簽核紀錄。</p>');
    $('generalApprovalList').querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    $('generalApprovalList').querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    $('generalApprovalList').querySelectorAll('[data-general-files]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_attachments').select('*').eq('request_id',el.dataset.generalFiles).eq('file_category','general').order('created_at');
      if(error){el.textContent='附件讀取失敗：'+error.message;return;}
      if(!data?.length){el.innerHTML='<span class="muted">無附件</span>';return;}
      const links=await Promise.all(data.map(async file=>{
        const signed=await client.storage.from('general-approval-files').createSignedUrl(file.storage_path,3600);
        return signed.error?'<span>'+esc(file.file_name)+'（無法開啟）</span>':'<a target="_blank" rel="noopener" href="'+signed.data.signedUrl+'">'+esc(file.file_name)+'</a>';
      }));
      el.innerHTML='<div class="muted">附件：'+links.join('、')+'</div>';
    });
    $('generalApprovalList').querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    $('generalApprovalList').querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
    $('generalApprovalList').querySelectorAll('[data-general-resubmit]').forEach(b=>b.addEventListener('click',()=>resubmitGeneralApproval(b.dataset.generalResubmit)));
    $('generalApprovalList').querySelectorAll('[data-general-logs]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_logs').select('*').eq('request_id',el.dataset.generalLogs).order('created_at');
      el.textContent=error?'歷程讀取失敗：'+error.message:(data||[]).map(x=>new Date(x.created_at).toLocaleString('zh-TW')+'｜'+x.actor_name+'｜'+({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'重新送簽'}[x.action]||x.action)+'｜'+(x.note||'')).join('\n')||'尚無歷程';
      el.style.whiteSpace='pre-wrap';
    });
  }
  async function printGeneralApproval(id){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    win.document.write('<p style="font-family:sans-serif;padding:24px">正在整理簽核單…</p>');
    const r=generalApprovalCache.find(x=>x.id===id);
    if(!r){win.close();alert('找不到申請資料，請重新整理。');return;}
    const [{data:logs,error:logError},{data:files,error:fileError}]=await Promise.all([
      client.from('general_approval_logs').select('*').eq('request_id',id).order('created_at'),
      client.from('general_approval_attachments').select('*').eq('request_id',id).eq('file_category','general').order('created_at')
    ]);
    if(logError||fileError){win.document.body.innerHTML='<p>讀取列印資料失敗：'+esc(logError?.message||fileError?.message)+'</p>';return;}
    const fileLinks=await Promise.all((files||[]).map(async f=>{
      const {data,error}=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      return '<li>'+esc(f.file_name)+(error?'（無法取得檔案連結）':' — <a href="'+data.signedUrl+'">開啟附件</a>')+'</li>';
    }));
    const logRows=(logs||[]).map(x=>'<tr><td>'+new Date(x.created_at).toLocaleString('zh-TW')+'</td><td>'+esc(x.actor_name)+'</td><td>'+esc(({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'補充後重新送簽'}[x.action]||x.action))+'</td><td>'+esc(x.note||'')+'</td></tr>').join('');
    const status=r.status==='approved'?'已核准結案':r.status==='returned'?'退回補充':'簽核中';
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>一般簽核單 - '+esc(r.subject)+'</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:8px;text-align:left;vertical-align:top}th{width:18%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:80px}.muted{color:#555}@media print{body{margin:12mm}a{color:#000;text-decoration:none}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單</h1><table><tr><th>簽呈單號</th><td>'+esc(r.document_no||'未編號')+'</td><th>申請日期</th><td>'+new Date(r.created_at).toLocaleDateString('zh-TW')+'</td><th>目前狀態</th><td>'+status+'</td></tr><tr><th>申請人</th><td>'+esc(r.applicant_name)+'</td><th>部門</th><td>'+esc(r.department)+'</td></tr><tr><th>申請類別</th><td>'+esc(r.category)+'</td><th>申請金額</th><td>'+(r.amount===null?'—':Number(r.amount).toLocaleString('zh-TW')+' 元')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject)+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(r.description)+'</td></tr></table><h3>附件清單</h3><ul>'+((fileLinks.length?fileLinks.join(''):'<li>無附件</li>'))+'</ul><h3>簽核歷程及意見</h3><table><thead><tr><th>日期時間</th><th>簽核人</th><th>動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+logRows+'</tbody></table><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\/script></html>');
    win.document.close();
  }

  let certificateArchiveRows=[];
  let standaloneCertificateRows=[];
  function renderCertificateArchive(){
    const q=($('certificateArchiveSearch').value||'').trim().toLowerCase();
    const rows=certificateArchiveRows.filter(x=>[x.file_name,x.document_no,x.applicant_name,x.department,x.subject].some(v=>String(v||'').toLowerCase().includes(q)));
    $('certificateArchiveList').innerHTML='<p class="muted">共 '+rows.length+' 份簽呈附帶證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">'+esc(x.document_no||'未編號')+'｜'+esc(x.applicant_name||'')+'｜'+esc(x.department||'')+'</div><div>'+esc(x.subject||'')+'｜上傳時間：'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載證照</a></div></article>').join('')||'<p class="muted">目前沒有簽呈附帶證照。</p>';
  }
  function renderStandaloneCertificates(){
    const q=($('standaloneCertificateSearch').value||'').trim().toLowerCase();
    const rows=standaloneCertificateRows.filter(x=>[x.file_name,x.uploader_name,x.uploader_employee_no,x.note].some(v=>String(v||'').toLowerCase().includes(q)));
    $('standaloneCertificateList').innerHTML='<p class="muted">共 '+rows.length+' 份獨立歸檔證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">上傳人：'+esc(x.uploader_name)+'（'+esc(x.uploader_employee_no)+'）｜'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div>'+esc(x.note||'無備註')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載</a><button class="danger" type="button" data-delete-certificate="'+x.id+'">刪除</button></div></article>').join('')||'<p class="muted">目前沒有獨立歸檔證照。</p>';
    $('standaloneCertificateList').querySelectorAll('[data-delete-certificate]').forEach(b=>b.addEventListener('click',()=>deleteStandaloneCertificate(b.dataset.deleteCertificate)));
  }
  async function loadCertificateArchive(){
    if(!(profile.role==='admin'||['JIN201001','JIN210823'].includes(profile.employee_no)))return;
    $('certificateArchiveList').innerHTML='<p class="muted">簽呈證照載入中…</p>';
    $('standaloneCertificateList').innerHTML='<p class="muted">獨立證照載入中…</p>';
    const [linked,standalone]=await Promise.all([
      client.from('general_approval_attachments').select('id,request_id,file_name,storage_path,created_at').eq('file_category','certificate').order('created_at',{ascending:false}),
      client.from('certificate_archive').select('*').order('created_at',{ascending:false})
    ]);
    if(linked.error){$('certificateArchiveList').textContent='簽呈證照讀取失敗：'+linked.error.message;return;}
    if(standalone.error){$('standaloneCertificateList').textContent='獨立證照讀取失敗：'+standalone.error.message;return;}
    const ids=[...new Set((linked.data||[]).map(x=>x.request_id))];
    let requests=[];
    if(ids.length){
      const result=await client.from('general_approvals').select('id,document_no,applicant_name,department,subject').in('id',ids);
      if(result.error){$('certificateArchiveList').textContent='簽呈資料讀取失敗：'+result.error.message;return;}
      requests=result.data||[];
    }
    const byId=new Map(requests.map(x=>[x.id,x]));
    certificateArchiveRows=[];
    for(const f of (linked.data||[])){
      const signed=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)certificateArchiveRows.push({...f,...(byId.get(f.request_id)||{}),signed_url:signed.data.signedUrl});
    }
    standaloneCertificateRows=[];
    for(const f of (standalone.data||[])){
      const signed=await client.storage.from('certificate-archive-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)standaloneCertificateRows.push({...f,signed_url:signed.data.signedUrl});
    }
    renderCertificateArchive();
    renderStandaloneCertificates();
  }
  async function uploadStandaloneCertificates(event){
    event.preventDefault();
    const files=[...$('standaloneCertificateFiles').files];
    const allowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(!files.length){say('standaloneCertificateMessage','請先選擇證照檔案。');return;}
    if(files.some(f=>!allowed.test(f.name))){say('standaloneCertificateMessage','僅支援 PDF 或圖片格式。');return;}
    if(files.some(f=>f.size>10*1024*1024)){say('standaloneCertificateMessage','單一檔案不可超過 10MB。');return;}
    say('standaloneCertificateMessage','正在上傳…');
    const errors=[];
    for(const file of files){
      const extension=(file.name.match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase()||'bin';
      const path=currentUser.id+'/'+crypto.randomUUID()+'.'+extension;
      const uploaded=await client.storage.from('certificate-archive-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){errors.push(file.name+'：'+uploaded.error.message);continue;}
      const saved=await client.from('certificate_archive').insert({uploader_user_id:currentUser.id,uploader_employee_no:profile.employee_no,uploader_name:profile.full_name,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,note:$('standaloneCertificateNote').value.trim()||null});
      if(saved.error){errors.push(file.name+'：資料登錄失敗 '+saved.error.message);await client.storage.from('certificate-archive-files').remove([path]);}
    }
    $('standaloneCertificateForm').reset();
    say('standaloneCertificateMessage',errors.length?'部分上傳失敗：'+errors.join('；'):'證照已上傳並歸檔。');
    await loadCertificateArchive();
  }
  async function deleteStandaloneCertificate(id){
    if(!confirm('確定刪除此筆獨立證照歸檔？'))return;
    const row=standaloneCertificateRows.find(x=>x.id===id);
    if(!row)return;
    const removed=await client.storage.from('certificate-archive-files').remove([row.storage_path]);
    if(removed.error){alert('檔案刪除失敗：'+removed.error.message);return;}
    const deleted=await client.from('certificate_archive').delete().eq('id',id);
    if(deleted.error){alert('資料刪除失敗：'+deleted.error.message);return;}
    await loadCertificateArchive();
  }

  async function reviewGeneralApproval(id,decision){
    const note=prompt(decision==='approved'?'請填寫簽核意見：':'請填寫退回原因及補充說明：');
    if(note===null)return;
    if(!note.trim()){alert('請填寫簽核意見／退回原因。');return;}
    const {error}=await client.rpc('review_general_approval',{p_request_id:id,p_decision:decision,p_note:note.trim()});
    if(error){alert('簽核處理失敗：'+error.message);return;}
    $('generalApprovalDetailDialog').close();\n    await Promise.all([loadGeneralApprovals(),loadGeneralApprovalInbox()]);alert(decision==='approved'?'已完成本階段簽核。':'已退回上一階段，並保留退回說明。');
  }
  async function resubmitGeneralApproval(id){
    const desc=$('general-resubmit-'+id).value.trim();
    if(!desc){alert('請補充申請內容後再重新送出。');return;}
    const {error}=await client.rpc('resubmit_general_approval',{p_request_id:id,p_description:desc});
    if(error){alert('重新送簽失敗：'+error.message);return;}
    await loadGeneralApprovals();alert('已補充並送往下一簽核階段。');
  }
  function printGeneralApprovalDraft(){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    const value=id=>$(id).value||'';
    const amount=value('generalApprovalAmount');
    const taxType=value('generalApprovalTaxType');
    const amountText=amount?'
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amountText)+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(amount).toLocaleString('zh-TW')+'元整（'+taxType+'）':'—';
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amount?Number(amount).toLocaleString('zh-TW')+' 元':'—')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(amount).toLocaleString('zh-TW')+'元整（'+taxType+'）':'—';
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amountText)+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo,p_tax_type:$('generalApprovalTaxType').value});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(amount).toLocaleString('zh-TW')+'元整（'+taxType+'）':'—';
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amount?Number(amount).toLocaleString('zh-TW')+' 元':'—')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(r.amount).toLocaleString('zh-TW')+'元整（'+esc(r.tax_type||'未註明')+'）')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject||'')+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" style="white-space:pre-wrap">'+esc(r.description||'')+'</td></tr></table><h3>附件及證照</h3><ul>'+(attachments.length?attachments.join(''):'<li>無附件</li>')+'</ul><h3>完整簽核歷程</h3><table class="detail-table"><thead><tr><th>日期時間</th><th>簽核人</th><th>處理動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+(history||'<tr><td colspan="4">尚無簽核歷程</td></tr>')+'</tbody></table>';
  }
  async function loadGeneralApprovalInbox(){
    const target=$('generalApprovalInboxList');
    if(!target)return;
    target.innerHTML='<p class="muted">一般簽核待辦載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').eq('status','pending').order('created_at',{ascending:false});
    if(error){target.textContent='一般簽核待辦讀取失敗：'+error.message;return;}
    const rows=(data||[]).filter(r=>canReviewGeneral(r));
    generalApprovalCache=data||[];
    target.innerHTML=rows.map(r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status pending">待簽核</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div></article>';
    }).join('')||'<p class="muted">目前沒有一般簽核待辦。</p>';
    target.querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    target.querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    target.querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    target.querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
  }

  async function loadLeaveAttachmentLinks(root, requestId=null) {
    const targets=requestId?[root]:Array.from(root.querySelectorAll('[data-leave-files]'));
    for(const target of targets){
      const id=requestId||target.dataset.leaveFiles;
      const {data,error}=await client.from('leave_request_attachments').select('file_name,storage_path').eq('request_id',id).order('created_at');
      if(error){target.textContent='附件讀取失敗';continue;}
      if(!data?.length){target.textContent='附件：無';continue;}
      const links=await Promise.all(data.map(async file=>{
        const {data:signed,error:signError}=await client.storage.from('leave-request-files').createSignedUrl(file.storage_path,3600);
        return signError?esc(file.file_name)+'（無法開啟）':'<a target="_blank" rel="noopener" href="'+esc(signed.signedUrl)+'">'+esc(file.file_name)+'</a>';
      }));
      target.innerHTML='附件：'+links.join('、');
    }
  }

  let allLeaveRecordsCache = [];
  async function loadAllLeaveRecords() {
    if(profile.role!=='admin') { $('allLeaveRecordsList').textContent='僅管理者可查看全公司請假紀錄。'; return; }
    $('allLeaveRecordsList').textContent='載入中…';
    const {data,error}=await client.from('leave_requests')
      .select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department,employee_no)')
      .order('start_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('allLeaveRecordsList').textContent='讀取失敗：'+error.message;return;}
    allLeaveRecordsCache=data||[];
    const departments=[...new Set(allLeaveRecordsCache.map(r=>r.employee_profiles?.department||r.department).filter(Boolean))].sort();
    const dept=$('leaveRecordDepartment');
    const previous=dept.value;
    dept.innerHTML='<option value="">全部部門</option>'+departments.map(d=>'<option value="'+esc(d)+'">'+esc(d)+'</option>').join('');
    if(departments.includes(previous)) dept.value=previous;
    renderAllLeaveRecords();
  }
  function getFilteredLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    return allLeaveRecordsCache.filter(r=>{
      const p=r.employee_profiles||{};
      const name=p.full_name||'', no=p.employee_no||r.employee_no||'', dept=p.department||r.department||'';
      if(from && r.start_date<from) return false;
      if(to && r.start_date>to) return false;
      if(department && dept!==department) return false;
      if(status && r.status!==status) return false;
      if(keyword && ![name,no,dept,r.leave_type,r.reason].some(v=>String(v||'').toLowerCase().includes(keyword))) return false;
      return true;
    });
  }
  function exportLeaveRecordsExcel() {
    if(profile?.role!=='admin'){alert('僅管理者可匯出全公司請假報表。');return;}
    if(!window.XLSX){alert('Excel 元件尚未載入，請重新整理後再試。');return;}
    const rows=getFilteredLeaveRecords();
    const statusLabel=r=>{
      if(String(r.cancellation_status||'').startsWith('pending_cancel_')) return ({pending_cancel_supervisor:'待主管簽核取消',pending_cancel_admin:'待管理者簽核取消',pending_cancel_executive:'待經營管理層簽核取消'}[r.cancellation_status]||r.cancellation_status);
      if(r.cancellation_status==='cancelled') return '已取消';
      if(r.cancellation_status==='cancel_rejected') return '取消未核准';
      return statusText(r.status);
    };
    const data=rows.map(r=>{
      const p=r.employee_profiles||{};
      return {
        '員工編號':p.employee_no||r.employee_no||'',
        '員工姓名':p.full_name||'',
        '部門':p.department||r.department||'',
        '假別':r.leave_type||'',
        '開始日期':r.start_date||'',
        '開始時間':r.start_time||'',
        '結束日期':r.end_date||'',
        '結束時間':r.end_time||'',
        '請假時數':Number(r.hours||0),
        '請假事由':r.reason||'',
        '職務代理人':r.delegate_name||'',
        '簽核狀態':statusLabel(r),
        '主管簽核日期':r.supervisor_reviewed_at||'',
        '管理者簽核日期':r.admin_reviewed_at||'',
        '經營管理層簽核日期':r.executive_reviewed_at||'',
        '申請日期':r.created_at?new Date(r.created_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'',
        '取消申請原因':r.cancellation_reason||''
      };
    });
    const ws=XLSX.utils.json_to_sheet(data);
    ws['!cols']=[{wch:16},{wch:14},{wch:16},{wch:12},{wch:13},{wch:11},{wch:13},{wch:11},{wch:12},{wch:32},{wch:18},{wch:22},{wch:22},{wch:22},{wch:24},{wch:22},{wch:30}];
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,ws,'請假紀錄');
    const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    XLSX.writeFile(wb,'今絢企業_請假報表_'+today+'.xlsx');
  }

  function renderAllLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    const rows=getFilteredLeaveRecords();
    $('allLeaveRecordsCount').textContent='共 '+rows.length+' 筆（全部 '+allLeaveRecordsCache.length+' 筆）';
    $('allLeaveRecordsList').innerHTML=rows.map(r=>{
      const p=r.employee_profiles||{};
      return '<div class="request-row"><div><b>'+esc(p.full_name||'員工')+'（'+esc(p.employee_no||r.employee_no||'')+'）</b><div class="muted">'+esc(p.department||r.department||'')+'｜'+esc(r.leave_type)+'</div><div class="muted">'+dateText(r.start_date)+' ～ '+dateText(r.end_date)+'</div><div class="muted leave-files" data-leave-files="'+r.id+'">附件載入中…</div></div><div>'+esc(r.hours)+' 小時</div><div><span class="status '+statusClass(r.status)+'">'+statusText(r.status)+'</span><div class="muted">'+esc(r.reason||'')+'</div></div><div class="muted">申請：'+(r.created_at?new Date(r.created_at).toLocaleDateString('zh-TW'):'—')+'</div></div>';
    }).join('')||'<p class="muted">沒有符合條件的請假紀錄。</p>';
    loadLeaveAttachmentLinks($('allLeaveRecordsList'));
  }

  async function loadLeaveBalanceStats() {
    $('leaveBalanceList').innerHTML='<p class="muted">統計資料載入中…</p>';
    const {data:people,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,department,is_active')
      .order('department').order('employee_no');
    if(error){$('leaveBalanceList').textContent='讀取員工資料失敗：'+error.message;return;}
    const ids=(people||[]).map(p=>p.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('leaveBalanceList').textContent='讀取特休異動紀錄失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    const active=(people||[]).filter(p=>p.is_active);
    const activeTotal=active.reduce((sum,p)=>sum+(totals[p.user_id]||0),0);
    $('leaveBalanceCount').textContent='在職員工 '+active.length+' 位';
    $('leaveBalanceTotal').textContent=activeTotal.toFixed(1).replace(/\.0$/,'');
    $('leaveBalanceList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">餘額依特休異動紀錄加總，包含年度給假、扣抵、調整及返還。</span><div><label style="display:inline-flex;align-items:center;gap:7px;margin:0 12px 0 0;font-weight:500"><input id="showInactiveLeaveBalances" type="checkbox" style="width:auto" ${includeInactiveLeaveBalances?'checked':''}>顯示停用員工</label><button class="secondary" id="refreshLeaveBalance" type="button">重新統計</button></div></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>目前剩餘特休</th><th>在職狀態</th></tr></thead>
        <tbody>${(people||[]).filter(p=>includeInactiveLeaveBalances||p.is_active).map(p=>`<tr>
          <td>${esc(p.employee_no)}</td><td><b>${esc(p.full_name)}</b></td><td>${esc(p.department||'—')}</td>
          <td><b>${(totals[p.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${p.is_active?'approved':'rejected'}">${p.is_active?'在職':'停用'}</span></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
    $('refreshLeaveBalance').addEventListener('click',loadLeaveBalanceStats);
    $('showInactiveLeaveBalances').addEventListener('change',e=>{includeInactiveLeaveBalances=e.target.checked;loadLeaveBalanceStats();});
  }

  async function loadEmployees() {
    const syncResult=await client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}});
    if(syncResult.error||syncResult.data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',syncResult.error||syncResult.data);
    const {data,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,job_title,department,hire_date,role,is_active')
      .order('department').order('employee_no');
    if(error){$('employeeList').textContent='讀取失敗：'+error.message;return;}
    employeeCache=data||[];
    const ids=employeeCache.map(e=>e.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('employeeList').textContent='讀取特休餘額失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    $('employeeList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">共 ${employeeCache.length} 位員工｜特休餘額依異動紀錄加總</span><button class="primary" id="addEmployeeButton">＋ 新增員工</button></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工</th><th>部門／職稱</th><th>權限</th><th>特休餘額</th><th>狀態</th><th>管理操作</th></tr></thead>
        <tbody>${employeeCache.map(e=>`<tr>
          <td><b>${esc(e.full_name)}</b><small>${esc(e.employee_no)}</small></td>
          <td>${esc(e.department)}<small>${esc(e.job_title||'—')}</small></td>
          <td>${esc(({admin:'管理者',department_manager:'部門主管',employee:'一般員工'})[e.role]||e.role)}</td>
          <td><b>${(totals[e.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${e.is_active?'approved':'rejected'}">${e.is_active?'在職':'停用'}</span></td>
          <td><div class="employee-actions">
            <button class="secondary" data-employee-edit="${e.user_id}">修改</button>
            <button class="secondary" data-employee-balance="${e.user_id}">調整特休</button>
            <button class="secondary" data-employee-reset-password="${e.user_id}">重設密碼</button>
            <button class="${e.is_active?'danger':'secondary'}" data-employee-toggle="${e.user_id}">${e.is_active?'停用':'恢復'}</button>
          </div></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
  }
  const taipeiDate = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const taipeiDateTime = (value) => value ? new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)) : '—';

  async function loadOvertime() {
    const month=$('overtimeMonth').value||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}).slice(0,7);
    $('overtimeMonth').value=month;
    const start=month+'-01';
    const end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    $('overtimeList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('overtime_requests').select('*').gte('overtime_date',start).lt('overtime_date',end).order('overtime_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('overtimeList').textContent='讀取加班紀錄失敗：'+error.message;return;}
    const rows=data||[];
    const approved=rows.filter(x=>x.status==='approved');
    const total=approved.reduce((n,x)=>n+Number(x.hours||0),0);
    const mine=approved.filter(x=>x.user_id===currentUser.id).reduce((n,x)=>n+Number(x.hours||0),0);
    $('overtimeCompanyTotal').textContent=profile.role==='admin'?total.toFixed(1):'—';
    $('overtimeMyTotal').textContent=mine.toFixed(1);
    $('overtimeCount').textContent=rows.length+' 筆';
    const canSeeTeam=profile.role==='admin'||profile.role==='department_manager';
    const employeeTotals={};
    approved.forEach(r=>{
      const key=r.employee_no||r.user_id;
      if(!employeeTotals[key]) employeeTotals[key]={employee_no:r.employee_no||'',name:r.employee_name||'',department:r.department||'',hours:0,count:0};
      employeeTotals[key].hours+=Number(r.hours||0);
      employeeTotals[key].count+=1;
    });
    const summaryRows=Object.values(employeeTotals).sort((x,y)=>y.hours-x.hours);
    $('overtimeEmployeeSummary').innerHTML=canSeeTeam
      ? (summaryRows.length
        ? '<div class="table-wrap"><table><thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>本月核准加班合計</th><th>核准筆數</th></tr></thead><tbody>'+summaryRows.map(x=>'<tr><td>'+esc(x.employee_no)+'</td><td>'+esc(x.name)+'</td><td>'+esc(x.department)+'</td><td><b>'+x.hours.toFixed(2)+' 小時</b></td><td>'+x.count+'</td></tr>').join('')+'</tbody></table></div>'
        : '<p class="muted">本月份尚無已核准的加班紀錄。</p>')
      : '<p class="muted">個人加班合計：'+mine.toFixed(2)+' 小時。</p>';
    $('overtimeList').innerHTML=rows.map(r=>{
      const status={pending_admin:'待管理者核准',approved:'已核准',rejected:'未核准'}[r.status]||r.status;
      const actions=profile.role==='admin'&&r.status==='pending_admin'?'<div class="row-actions"><button class="primary" data-overtime-review="approved" data-id="'+r.id+'">核准</button><button class="danger" data-overtime-review="rejected" data-id="'+r.id+'">不核准</button></div>':'';
      return '<div class="request-row"><div><b>'+esc(r.employee_name)+'｜'+esc(r.employee_no)+'</b><div class="muted">'+esc(r.department)+'｜'+dateText(r.overtime_date)+' '+String(r.start_time).slice(0,5)+'～'+String(r.end_time).slice(0,5)+'</div><div class="muted">'+esc(r.reason)+'</div>'+(r.review_note?'<div class="muted">簽核意見：'+esc(r.review_note)+'</div>':'')+'</div><div><b>'+Number(r.hours).toFixed(2)+' 小時</b></div><div><span class="status '+(r.status==='approved'?'approved':r.status==='rejected'?'rejected':'pending')+'">'+status+'</span></div><div>'+actions+'</div></div>';
    }).join('')||'<p class="muted">本月份尚無加班申請紀錄。</p>';
  }
  $('overtimeForm').addEventListener('submit',async e=>{
    e.preventDefault();
    say('overtimeMessage','送出中…');
    const payload={user_id:currentUser.id,overtime_date:$('overtimeDate').value,start_time:$('overtimeStart').value,end_time:$('overtimeEnd').value,reason:$('overtimeReason').value.trim()};
    if(!payload.overtime_date||!payload.start_time||!payload.end_time||!payload.reason){say('overtimeMessage','請完整填寫加班日期、時間及原因。');return;}
    if(payload.end_time<=payload.start_time){say('overtimeMessage','結束時間必須晚於開始時間；跨日加班請分開申請。');return;}
    const {error}=await client.from('overtime_requests').insert(payload);
    if(error){say('overtimeMessage','送出失敗：'+error.message);return;}
    $('overtimeForm').reset();say('overtimeMessage','加班申請已送出，等待管理者核准。',true);await loadOvertime();
  });
  $('overtimeMonth').addEventListener('change',loadOvertime);
  $('overtimeList').addEventListener('click',async e=>{
    const b=e.target.closest('[data-overtime-review]');
    if(!b)return;
    if(profile.role!=='admin'){alert('僅管理者可以核准加班申請。');return;}
    const note=prompt('簽核意見（可留空）：')||'';
    b.disabled=true;
    const {error}=await client.rpc('review_overtime_request',{p_request_id:b.dataset.id,p_decision:b.dataset.overtimeReview,p_review_note:note});
    if(error){alert('簽核失敗：'+error.message);b.disabled=false;return;}
    await loadOvertime();
  });

  async function loadAttendance() {
    const today=taipeiDate();
    $('attendanceToday').textContent=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'long',day:'numeric',weekday:'long'}).format(new Date());
    $('attendanceMonthFilter').value=$('attendanceMonthFilter').value||today.slice(0,7);
    const month=$('attendanceMonthFilter').value;
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    const {data:mine,error:mineError}=await client.from('attendance_records').select('*').eq('user_id',currentUser.id).gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false});
    if(mineError){$('myAttendanceList').textContent='讀取失敗：'+mineError.message;return;}
    const todayRecord=(mine||[]).find(r=>r.work_date===today);
    $('attendanceStatus').textContent=!todayRecord?'尚未上班打卡':todayRecord.check_out_at?'已完成今日上下班打卡':'已上班打卡，尚未下班';
    $('clockInButton').disabled=!!todayRecord;
    $('clockOutButton').disabled=!todayRecord||!!todayRecord.check_out_at;
    $('myAttendanceList').innerHTML=(mine||[]).map(r=>`<div class="attendance-row"><div><b>${dateText(r.work_date)}</b><small>${r.work_date===today?'今日':''}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`).join('')||'<p class="muted">目前沒有打卡紀錄。</p>';
    const canViewTeam=['admin','department_manager'].includes(profile.role);
    $('attendanceAdminSection').classList.toggle('hidden',!canViewTeam);
    if(canViewTeam) await loadTeamAttendance();
  }
  async function loadTeamAttendance() {
    const month=$('attendanceMonthFilter').value||taipeiDate().slice(0,7);
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    let query=client.from('attendance_records').select('*').gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false}).order('department').order('employee_no');
    if(profile.role==='department_manager') query=query.eq('department',profile.department);
    const [{data:records,error},{data:people, error:peopleError}]=await Promise.all([
      query,
      client.from('employee_profiles').select('user_id,full_name,employee_no,department')
    ]);
    if(error||peopleError){$('attendanceTeamList').textContent='讀取失敗：'+(error||peopleError).message;return;}
    const byId=Object.fromEntries((people||[]).map(p=>[p.user_id,p]));
    $('attendanceTeamList').innerHTML=(records||[]).map(r=>{
      const person=byId[r.user_id]||{};
      return `<div class="attendance-row"><div><b>${esc(person.full_name||r.employee_no)}</b><small>${esc(r.employee_no)}｜${esc(r.department)}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`;
    }).join('')||'<p class="muted">該日期尚無打卡紀錄。</p>';
  }
  function previousTaipeiMonth(){const d=new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Taipei'}));d.setDate(1);d.setMonth(d.getMonth()-1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');}
  function archiveMonthRange(month){const a=month.split('-').map(Number);return {start:month+'-01',end:new Date(Date.UTC(a[0],a[1],1)).toISOString().slice(0,10)};}
  function archiveTaipeiTime(v){return v?new Date(v).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'';}
  async function loadAttendanceArchive(){
    if(profile?.role!=='admin'){goto('overview');return;}
    if(!$('attendanceArchiveMonth').value)$('attendanceArchiveMonth').value=previousTaipeiMonth();
    const month=$('attendanceArchiveMonth').value,range=archiveMonthRange(month);
    const nowMonth=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
    if(month>=nowMonth){say('attendanceArchiveMessage','只能歸檔已結束的月份，請選擇上個月或更早月份。');$('downloadAttendanceArchive').disabled=true;return;}
    $('downloadAttendanceArchive').disabled=true;$('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage','正在整理全體員工出勤資料…');
    const [pr,lr]=await Promise.all([client.from('employee_profiles').select('user_id,employee_no,full_name,department,is_active').eq('is_active',true).order('department').order('employee_no'),client.from('attendance_archive_logs').select('*').order('archive_month',{ascending:false})]);
    if(pr.error||lr.error){say('attendanceArchiveMessage','讀取歸檔資料失敗：'+(pr.error||lr.error).message);return;}
    const records=[];for(let offset=0;;offset+=1000){const r=await client.from('attendance_records').select('*').gte('work_date',range.start).lt('work_date',range.end).order('work_date').order('employee_no').range(offset,offset+999);if(r.error){say('attendanceArchiveMessage','讀取打卡紀錄失敗：'+r.error.message);return;}records.push(...(r.data||[]));if(!r.data||r.data.length<1000)break;}
    const people=pr.data||[],byId=Object.fromEntries(people.map(p=>[p.user_id,p]));
    const rows=records.map(r=>{const p=byId[r.user_id]||{},a=[];if(!r.check_in_at)a.push('缺少上班打卡');if(!r.check_out_at)a.push('缺少下班打卡');return {'員工編號':r.employee_no||p.employee_no||'','員工姓名':p.full_name||'','部門':r.department||p.department||'','出勤日期':r.work_date||'','上班打卡時間':archiveTaipeiTime(r.check_in_at),'下班打卡時間':archiveTaipeiTime(r.check_out_at),'上班GPS緯度':r.check_in_latitude??'','上班GPS經度':r.check_in_longitude??'','上班定位精度(公尺)':r.check_in_accuracy??'','上班距公司距離(公尺)':r.check_in_distance_m??'','下班GPS緯度':r.check_out_latitude??'','下班GPS經度':r.check_out_longitude??'','下班定位精度(公尺)':r.check_out_accuracy??'','下班距公司距離(公尺)':r.check_out_distance_m??'','異常提示':a.join('；')};});
    const sm=new Map(people.map(p=>[p.employee_no,{'員工編號':p.employee_no,'員工姓名':p.full_name,'部門':p.department,'出勤紀錄天數':0,'缺少上班打卡':0,'缺少下班打卡':0,'完整打卡天數':0}]));
    records.forEach(r=>{const p=byId[r.user_id],s=p&&sm.get(p.employee_no);if(!s)return;s['出勤紀錄天數']++;if(!r.check_in_at)s['缺少上班打卡']++;if(!r.check_out_at)s['缺少下班打卡']++;if(r.check_in_at&&r.check_out_at)s['完整打卡天數']++;});
    const done=(lr.data||[]).find(x=>String(x.archive_month).slice(0,7)===month);attendanceArchiveCache={month,rows,summary:[...sm.values()],people,done};attendanceArchiveConfirmed=false;
    $('attendanceArchiveRows').textContent=String(rows.length);$('attendanceArchiveEmployees').textContent=String(people.length);$('attendanceArchiveAnomalies').textContent=String(rows.filter(x=>x['異常提示']).length);$('attendanceArchiveStatus').value=done?'已確認歸檔｜'+archiveTaipeiTime(done.confirmed_at):'尚未確認歸檔';$('downloadAttendanceArchive').disabled=false;
    $('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage',done?'此月份已有歸檔確認紀錄；仍可重新下載備份。':'資料整理完成。請下載 Excel 並確認已存入指定硬碟及資料夾。',true);
    $('attendanceArchiveHistory').innerHTML=(lr.data||[]).map(x=>'<div class="request-row"><div><b>'+esc(String(x.archive_month).slice(0,7))+'</b><small>'+esc(x.file_name)+'</small></div><div>'+Number(x.row_count)+' 筆紀錄</div><div>'+esc(x.confirmed_employee_no)+'</div><div><span class="status approved">已確認</span></div></div>').join('')||'<p class="muted">尚無已確認的歸檔月份。</p>';
  }
  async function downloadAttendanceArchive(){if(!attendanceArchiveCache||!window.XLSX){say('attendanceArchiveMessage','Excel 模組尚未載入或資料尚未整理完成。');return;}const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',wb=XLSX.utils.book_new(),d=XLSX.utils.json_to_sheet(c.rows),s=XLSX.utils.json_to_sheet(c.summary);d['!cols']=[{wch:14},{wch:12},{wch:14},{wch:14},{wch:22},{wch:22},{wch:15},{wch:15},{wch:18},{wch:20},{wch:15},{wch:15},{wch:18},{wch:20},{wch:24}];XLSX.utils.book_append_sheet(wb,d,'每日打卡明細');XLSX.utils.book_append_sheet(wb,s,'員工月統計');try{const bytes=XLSX.write(wb,{bookType:'xlsx',type:'array'}),blob=new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});if(window.showSaveFilePicker){const handle=await window.showSaveFilePicker({suggestedName:name,types:[{description:'Excel 活頁簿',accept:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['.xlsx']}}]});const writable=await handle.createWritable();await writable.write(blob);await writable.close();}else{XLSX.writeFile(wb,name);}attendanceArchiveConfirmed=true;$('confirmAttendanceArchive').disabled=!!c.done;say('attendanceArchiveMessage',window.showSaveFilePicker?'檔案已儲存。請確認位置無誤後，再按「我已儲存檔案，確認完成歸檔」。':'已啟動 Excel 下載。請在瀏覽器下載設定中選擇儲存位置，確認檔案已存妥後再按「我已儲存檔案，確認完成歸檔」。',true);}catch(e){if(e&&e.name==='AbortError'){say('attendanceArchiveMessage','您已取消儲存，尚未完成下載或歸檔。');return;}say('attendanceArchiveMessage','Excel 儲存失敗：'+(e.message||e));}}
  async function confirmAttendanceArchive(){if(!attendanceArchiveCache||!attendanceArchiveConfirmed){say('attendanceArchiveMessage','請先下載 Excel，並確認檔案已儲存完成。');return;}if(attendanceArchiveCache.done){say('attendanceArchiveMessage','此月份已經確認歸檔，不需重複登記。',true);return;}if(!confirm('請再次確認 Excel 檔案已儲存至指定硬碟及資料夾。確認後將登記本月份已完成歸檔。'))return;const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',r=await client.from('attendance_archive_logs').insert({archive_month:c.month+'-01',file_name:name,row_count:c.rows.length,employee_count:c.people.length,confirmed_by:currentUser.id,confirmed_employee_no:profile.employee_no});if(r.error){say('attendanceArchiveMessage','歸檔確認登記失敗：'+r.error.message);return;}say('attendanceArchiveMessage','已完成本月份歸檔確認。系統只記錄確認資訊，不會刪除原始打卡資料。',true);await loadAttendanceArchive();}
  function getPunchLocation() {
    return new Promise((resolve,reject)=>{
      if(!navigator.geolocation){reject(new Error('此裝置或瀏覽器不支援 GPS 定位，無法打卡。'));return;}
      navigator.geolocation.getCurrentPosition(
        position=>{
          const {latitude,longitude,accuracy}=position.coords;
          if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||!Number.isFinite(accuracy)){
            reject(new Error('無法取得有效 GPS 座標，請確認定位功能後重試。'));return;
          }
          resolve({p_latitude:latitude,p_longitude:longitude,p_accuracy:accuracy});
        },
        error=>{
          const messages={
            1:'您尚未允許定位權限，請在瀏覽器設定允許此網站使用位置後再打卡。',
            2:'目前無法取得 GPS 位置，請確認裝置定位已開啟並移至訊號較佳處。',
            3:'GPS 定位逾時，請稍後重試。'
          };
          reject(new Error(messages[error.code]||'GPS 定位失敗，無法打卡。'));
        },
        {enableHighAccuracy:true,timeout:20000,maximumAge:0}
      );
    });
  }
  async function clockAction(action) {
    const button=$(action==='clock_in'?'clockInButton':'clockOutButton');
    button.disabled=true;
    try {
      const location=await getPunchLocation();
      const {error}=await client.rpc(action,location);
      if(error) throw error;
      alert(action==='clock_in'?'上班打卡成功。':'下班打卡成功。');
    } catch(error) {
      alert('打卡失敗：'+(error.message||'請確認定位權限及公司打卡範圍。'));
    } finally {
      await loadAttendance();
    }
  }
  $('clockInButton').addEventListener('click',()=>clockAction('clock_in'));
  $('clockOutButton').addEventListener('click',()=>clockAction('clock_out'));
  $('attendanceRefreshButton').addEventListener('click',loadTeamAttendance);
  $('attendanceMonthFilter').addEventListener('change',loadAttendance);
  function openEmployeeEdit(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('employeeEditUserId').value=e.user_id;
    $('employeeEditNo').value=e.employee_no;
    $('employeeEditName').value=e.full_name;
    $('employeeEditTitle').value=e.job_title||'';
    $('employeeEditDepartment').value=e.department;
    $('employeeEditHireDate').value=e.hire_date||'';
    $('employeeEditRole').value=e.role;
    $('employeeEditMessage').textContent='';
    $('employeeEditDialog').showModal();
  }
  function openEmployeeBalance(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('balanceEmployeeId').value=e.user_id;
    $('balanceEmployeeName').textContent=e.full_name+'（'+e.employee_no+'）';
    $('balanceHours').value='';
    $('balanceNote').value='';
    $('balanceMessage').textContent='';
    $('employeeBalanceDialog').showModal();
  }
  async function saveEmployeeEdit(ev) {
    ev.preventDefault();
    const id=$('employeeEditUserId').value;
    const payload={full_name:$('employeeEditName').value.trim(),job_title:$('employeeEditTitle').value.trim(),
      department:$('employeeEditDepartment').value.trim(),hire_date:$('employeeEditHireDate').value||null,
      role:$('employeeEditRole').value,updated_at:new Date().toISOString()};
    if(!payload.full_name||!payload.department){say('employeeEditMessage','姓名及部門不可空白。');return;}
    if(id===currentUser.id && (!profile.is_active || payload.role!=='admin')){say('employeeEditMessage','不可停用自己或移除自己的管理者權限。');return;}
    const {error}=await client.from('employee_profiles').update(payload).eq('user_id',id);
    if(error){say('employeeEditMessage','儲存失敗：'+error.message);return;}
    $('employeeEditDialog').close(); await loadEmployees();
    if(id===currentUser.id){await loadProfile();}
  }
  async function saveEmployeeBalance(ev) {
    ev.preventDefault();
    const id=$('balanceEmployeeId').value, hours=Number($('balanceHours').value), note=$('balanceNote').value.trim();
    if(!Number.isFinite(hours)||hours===0||!note){say('balanceMessage','請輸入非 0 時數及異動原因。');return;}
    const {error}=await client.rpc('adjust_employee_leave_balance',{p_employee_user_id:id,p_hours:hours,p_note:note});
    if(error){say('balanceMessage','調整失敗：'+error.message);return;}
    $('employeeBalanceDialog').close(); await loadEmployees();
  }
  async function toggleEmployee(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    if(id===currentUser.id){alert('為避免管理者將自己停用，不能在此操作自己的帳號。');return;}
    const action=e.is_active?'停用':'恢復';
    if(!confirm(`確定要${action}「${e.full_name}」嗎？`))return;
    const {data,error}=await client.functions.invoke('manage-employee-status',{body:{user_id:id,active:!e.is_active}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try{const response=error.context;if(response&&typeof response.clone==='function'){const body=await response.clone().json();detail=body?.error||detail;}}catch(_){}
      alert(action+'失敗：'+detail);
      await loadEmployees();
      return;
    }
    if(data?.success!==true){alert(action+'失敗：'+(data?.error||'伺服器未確認操作結果'));return;}
    alert('已'+action+'「'+e.full_name+'」的帳號。'+(!e.is_active?'該員工必須重新登入才能使用系統。':''));
    await loadEmployees();
  }
  $('employeeList').addEventListener('click',e=>{
    if(e.target.closest('#addEmployeeButton')) { openAddEmployee(); return; }
    const edit=e.target.closest('[data-employee-edit]');
    const balance=e.target.closest('[data-employee-balance]');
    const toggle=e.target.closest('[data-employee-toggle]');
    const reset=e.target.closest('[data-employee-reset-password]');
    if(edit)openEmployeeEdit(edit.dataset.employeeEdit);
    if(balance)openEmployeeBalance(balance.dataset.employeeBalance);
    if(toggle)toggleEmployee(toggle.dataset.employeeToggle);
    if(reset)resetEmployeePassword(reset.dataset.employeeResetPassword);
  });
  async function resetEmployeePassword(id) {
    const employee=employeeCache.find(x=>x.user_id===id); if(!employee)return;
    if(id===currentUser.id){alert('不能透過此功能重設自己的密碼。');return;}
    if(!confirm('確定將「'+employee.full_name+'」的初始密碼重設為員工編號「'+employee.employee_no+'」嗎？重設後首次登入會要求修改密碼。'))return;
    const {data,error}=await client.functions.invoke('reset-employee-password',{body:{user_id:id}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try {
        const response=error.context;
        if(response && typeof response.clone==='function'){
          const body=await response.clone().json();
          detail=body?.error ? body.error+(body.reason?'\n原因：'+body.reason:'')+(body.role?'\n目前權限：'+body.role:'')+(body.is_active!==undefined?'\n帳號啟用狀態：'+body.is_active:'') : JSON.stringify(body);
        }
      } catch {}
      alert('密碼重設失敗：\n'+detail);
      return;
    }
    const confirmedName=data?.fullName||data?.full_name||employee.full_name;
    const confirmedNo=data?.employeeNo||data?.employee_no||employee.employee_no;
    if(data?.success!==true){alert('密碼重設尚未完成，請勿交付初始密碼。\n'+(data?.error||'請稍後再試'));return;}
    alert('密碼已成功重設。\n員工：'+confirmedName+'\n登入帳號：'+confirmedNo.toLowerCase()+'@jinshiuan.local\n初始密碼：'+confirmedNo+'\n請員工首次登入後立即修改密碼。');
  }
  function openAddEmployee() {
    $('addEmployeeForm').reset();
    $('newEmployeeLeave').value='0';
    $('addEmployeeMessage').textContent='';
    $('addEmployeeDialog').showModal();
  }
  async function saveNewEmployee(ev) {
    ev.preventDefault();
    const payload={
      employee_no:$('newEmployeeNo').value.trim().toUpperCase(),
      full_name:$('newEmployeeName').value.trim(),
      job_title:$('newEmployeeTitle').value.trim(),
      department:$('newEmployeeDepartment').value.trim(),
      hire_date:$('newEmployeeHireDate').value||null,
      role:$('newEmployeeRole').value,
      initial_leave_hours:Number($('newEmployeeLeave').value||0)
    };
    if(!/^[A-Z0-9-]{4,30}$/.test(payload.employee_no)){say('addEmployeeMessage','員工編號請使用 4～30 位英文字母、數字或連字號。');return;}
    if(!payload.full_name||!payload.department){say('addEmployeeMessage','姓名及部門不可空白。');return;}
    if(!Number.isFinite(payload.initial_leave_hours)||payload.initial_leave_hours<0){say('addEmployeeMessage','初始特休時數不可小於 0。');return;}
    const button=$('saveNewEmployee');
    button.disabled=true; button.textContent='建立中…';
    const {data,error}=await client.functions.invoke('create-employee',{body:payload});
    button.disabled=false; button.textContent='建立員工帳號';
    if(error){say('addEmployeeMessage','建立失敗：'+(data?.error||error.message));return;}
    $('addEmployeeDialog').close();
    alert('員工建立成功！\n登入帳號：'+data.account+'\n初始密碼：'+data.initialPassword+'\n請妥善交付員工，首次登入必須修改密碼。');
    await loadEmployees();
  }
  $('employeeEditForm').addEventListener('submit',saveEmployeeEdit);
  $('addEmployeeForm').addEventListener('submit',saveNewEmployee);
  $('cancelAddEmployee').addEventListener('click',()=>$('addEmployeeDialog').close());
  $('employeeBalanceForm').addEventListener('submit',saveEmployeeBalance);
  $('cancelEmployeeEdit').addEventListener('click',()=>$('employeeEditDialog').close());
  $('cancelEmployeeBalance').addEventListener('click',()=>$('employeeBalanceDialog').close());
  let reviewingCancellation=false;
  async function requestCancellation(id) {
    const reason=prompt('請填寫取消原因：');
    if(reason===null) return;
    if(!reason.trim()){alert('請填寫取消原因。');return;}
    const {error}=await client.rpc('request_leave_cancellation',{p_request_id:id,p_reason:reason.trim()});
    if(error){alert('取消申請失敗：'+error.message);return;}
    await loadRequests();
    await loadOverview();
    alert('取消申請已送出。尚未核准的假單會直接取消；已核准假單將依原簽核流程審核。');
  }
  async function openReview(id) {
    const {data,error}=await client.from('leave_requests').select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department)').eq('id',id).single();
    if(error){alert(error.message);return;}
    reviewingCancellation=String(data.cancellation_status||'').startsWith('pending_cancel_');
    reviewStage=data.status;
    $('reviewRequestId').value=id;
    $('reviewTitle').textContent=(data.employee_profiles?.full_name||'員工')+'｜'+data.leave_type+'｜'+data.hours+' 小時'+(reviewingCancellation?'｜取消申請':'');
    $('reviewNote').value='';
    const attachmentBox=$('reviewLeaveAttachments');
    if(attachmentBox){attachmentBox.innerHTML='<span class="muted">附件載入中…</span>';loadLeaveAttachmentLinks(attachmentBox,id);}
    $('reviewDialog').showModal();
  }
  async function submitReview(decision) {
    const id=$('reviewRequestId').value;
    const rpcName=reviewingCancellation?'review_leave_cancellation':'review_leave_request';
    const {error}=await client.rpc(rpcName,{p_request_id:id,p_decision:decision,p_review_note:$('reviewNote').value||''});
    if(error){say('reviewMessage','處理失敗：'+error.message);return;}
    $('reviewDialog').close();
    await loadApprovals();
    await loadOverview();
  }

  let generalApprovalCache=[];
  const generalStageLabel={supervisor:'部門主管簽核',admin:'管理者簽核',executive:'經營管理簽核',applicant:'待申請人補充',completed:'已結案'};
  function isGeneralSupervisor(r){return (profile.role==='department_manager'&&profile.department===r.department)||(profile.role==='admin'&&r.department==='業務部'&&!['JIN201001','JIN210823'].includes(profile.employee_no));}
  function canReviewGeneral(r){
    if(r.status!=='pending') return false;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    if(r.current_stage==='executive') return ['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  function canResubmitGeneral(r){
    if(r.status!=='returned') return false;
    if(r.current_stage==='applicant') return r.applicant_user_id===currentUser.id;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  async function loadGeneralApprovalNumbers(){
    const select=$('generalApprovalNo');
    const previous=select.value;
    select.innerHTML='<option value="">請選擇簽呈單號</option>';
    const {data:usedData,error}=await client.rpc('get_used_general_approval_numbers');
    if(error){select.innerHTML='<option value="">單號載入失敗：'+esc(error.message)+'</option>';return;}
    const used=new Set(usedData||[]);
    for(let n=1;n<=9999;n++){
      const no='JIS-2027'+String(n).padStart(4,'0');
      const option=document.createElement('option');
      option.value=no;
      option.textContent=used.has(no)?no+'（已使用）':no;
      if(used.has(no)){option.disabled=true;option.style.backgroundColor='#111';option.style.color='#fff';}
      select.appendChild(option);
    }
    if(previous&&!used.has(previous))select.value=previous;
  }
  async function loadGeneralApprovals(){
    await loadGeneralApprovalNumbers();
    $('generalApprovalDate').value=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    $('generalApprovalApplicant').value=profile.full_name;
    $('generalApprovalDepartment').value=profile.department;
    $('generalApprovalList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').order('created_at',{ascending:false});
    if(error){$('generalApprovalList').textContent='讀取失敗：'+error.message;return;}
    generalApprovalCache=data||[];
    const completed=generalApprovalCache.filter(r=>r.status==='approved');
    const own=generalApprovalCache.filter(r=>r.applicant_user_id===currentUser.id&&r.status!=='approved');
    const inbox=generalApprovalCache.filter(r=>r.applicant_user_id!==currentUser.id&&(canReviewGeneral(r)||canResubmitGeneral(r)));
    const renderCard=r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      const status=r.status==='approved'?'已核准結案':r.status==='returned'?'已退回補充':'簽核中';
      const buttons=canReviewGeneral(r)?'<div class="row-actions"><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div>':'';
      const resubmit=canResubmitGeneral(r)?'<label>補充內容<textarea id="general-resubmit-'+r.id+'" rows="3">'+esc(r.description)+'</textarea></label><button class="primary" data-general-resubmit="'+r.id+'">補充後重新送簽</button>':'';
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status '+(r.status==='approved'?'approved':'pending')+'">'+status+'</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div data-general-files="'+r.id+'">附件載入中…</div><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button></div>'+buttons+resubmit+'<details style="margin-top:10px"><summary>查看簽核歷程</summary><div class="muted" data-general-logs="'+r.id+'">載入中…</div></details></article>';
    };
    $('generalApprovalList').innerHTML='<h3>待我簽核（'+inbox.length+'）</h3>'+(inbox.map(renderCard).join('')||'<p class="muted">目前沒有待簽核案件。</p>')+'<hr><h3>我的申請（'+own.length+'）</h3>'+(own.map(renderCard).join('')||'<p class="muted">尚無申請紀錄。</p>')+'<hr><h3>已完成簽核紀錄（'+completed.length+'）</h3><p class="muted">以下為目前帳號依系統權限可查閱的已核准結案案件；可開啟簽核歷程或列印完整簽核單。</p>'+(completed.map(renderCard).join('')||'<p class="muted">目前尚無已完成簽核紀錄。</p>');
    $('generalApprovalList').querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    $('generalApprovalList').querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    $('generalApprovalList').querySelectorAll('[data-general-files]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_attachments').select('*').eq('request_id',el.dataset.generalFiles).eq('file_category','general').order('created_at');
      if(error){el.textContent='附件讀取失敗：'+error.message;return;}
      if(!data?.length){el.innerHTML='<span class="muted">無附件</span>';return;}
      const links=await Promise.all(data.map(async file=>{
        const signed=await client.storage.from('general-approval-files').createSignedUrl(file.storage_path,3600);
        return signed.error?'<span>'+esc(file.file_name)+'（無法開啟）</span>':'<a target="_blank" rel="noopener" href="'+signed.data.signedUrl+'">'+esc(file.file_name)+'</a>';
      }));
      el.innerHTML='<div class="muted">附件：'+links.join('、')+'</div>';
    });
    $('generalApprovalList').querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    $('generalApprovalList').querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
    $('generalApprovalList').querySelectorAll('[data-general-resubmit]').forEach(b=>b.addEventListener('click',()=>resubmitGeneralApproval(b.dataset.generalResubmit)));
    $('generalApprovalList').querySelectorAll('[data-general-logs]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_logs').select('*').eq('request_id',el.dataset.generalLogs).order('created_at');
      el.textContent=error?'歷程讀取失敗：'+error.message:(data||[]).map(x=>new Date(x.created_at).toLocaleString('zh-TW')+'｜'+x.actor_name+'｜'+({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'重新送簽'}[x.action]||x.action)+'｜'+(x.note||'')).join('\n')||'尚無歷程';
      el.style.whiteSpace='pre-wrap';
    });
  }
  async function printGeneralApproval(id){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    win.document.write('<p style="font-family:sans-serif;padding:24px">正在整理簽核單…</p>');
    const r=generalApprovalCache.find(x=>x.id===id);
    if(!r){win.close();alert('找不到申請資料，請重新整理。');return;}
    const [{data:logs,error:logError},{data:files,error:fileError}]=await Promise.all([
      client.from('general_approval_logs').select('*').eq('request_id',id).order('created_at'),
      client.from('general_approval_attachments').select('*').eq('request_id',id).eq('file_category','general').order('created_at')
    ]);
    if(logError||fileError){win.document.body.innerHTML='<p>讀取列印資料失敗：'+esc(logError?.message||fileError?.message)+'</p>';return;}
    const fileLinks=await Promise.all((files||[]).map(async f=>{
      const {data,error}=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      return '<li>'+esc(f.file_name)+(error?'（無法取得檔案連結）':' — <a href="'+data.signedUrl+'">開啟附件</a>')+'</li>';
    }));
    const logRows=(logs||[]).map(x=>'<tr><td>'+new Date(x.created_at).toLocaleString('zh-TW')+'</td><td>'+esc(x.actor_name)+'</td><td>'+esc(({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'補充後重新送簽'}[x.action]||x.action))+'</td><td>'+esc(x.note||'')+'</td></tr>').join('');
    const status=r.status==='approved'?'已核准結案':r.status==='returned'?'退回補充':'簽核中';
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>一般簽核單 - '+esc(r.subject)+'</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:8px;text-align:left;vertical-align:top}th{width:18%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:80px}.muted{color:#555}@media print{body{margin:12mm}a{color:#000;text-decoration:none}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單</h1><table><tr><th>簽呈單號</th><td>'+esc(r.document_no||'未編號')+'</td><th>申請日期</th><td>'+new Date(r.created_at).toLocaleDateString('zh-TW')+'</td><th>目前狀態</th><td>'+status+'</td></tr><tr><th>申請人</th><td>'+esc(r.applicant_name)+'</td><th>部門</th><td>'+esc(r.department)+'</td></tr><tr><th>申請類別</th><td>'+esc(r.category)+'</td><th>申請金額</th><td>'+(r.amount===null?'—':Number(r.amount).toLocaleString('zh-TW')+' 元')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject)+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(r.description)+'</td></tr></table><h3>附件清單</h3><ul>'+((fileLinks.length?fileLinks.join(''):'<li>無附件</li>'))+'</ul><h3>簽核歷程及意見</h3><table><thead><tr><th>日期時間</th><th>簽核人</th><th>動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+logRows+'</tbody></table><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\/script></html>');
    win.document.close();
  }

  let certificateArchiveRows=[];
  let standaloneCertificateRows=[];
  function renderCertificateArchive(){
    const q=($('certificateArchiveSearch').value||'').trim().toLowerCase();
    const rows=certificateArchiveRows.filter(x=>[x.file_name,x.document_no,x.applicant_name,x.department,x.subject].some(v=>String(v||'').toLowerCase().includes(q)));
    $('certificateArchiveList').innerHTML='<p class="muted">共 '+rows.length+' 份簽呈附帶證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">'+esc(x.document_no||'未編號')+'｜'+esc(x.applicant_name||'')+'｜'+esc(x.department||'')+'</div><div>'+esc(x.subject||'')+'｜上傳時間：'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載證照</a></div></article>').join('')||'<p class="muted">目前沒有簽呈附帶證照。</p>';
  }
  function renderStandaloneCertificates(){
    const q=($('standaloneCertificateSearch').value||'').trim().toLowerCase();
    const rows=standaloneCertificateRows.filter(x=>[x.file_name,x.uploader_name,x.uploader_employee_no,x.note].some(v=>String(v||'').toLowerCase().includes(q)));
    $('standaloneCertificateList').innerHTML='<p class="muted">共 '+rows.length+' 份獨立歸檔證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">上傳人：'+esc(x.uploader_name)+'（'+esc(x.uploader_employee_no)+'）｜'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div>'+esc(x.note||'無備註')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載</a><button class="danger" type="button" data-delete-certificate="'+x.id+'">刪除</button></div></article>').join('')||'<p class="muted">目前沒有獨立歸檔證照。</p>';
    $('standaloneCertificateList').querySelectorAll('[data-delete-certificate]').forEach(b=>b.addEventListener('click',()=>deleteStandaloneCertificate(b.dataset.deleteCertificate)));
  }
  async function loadCertificateArchive(){
    if(!(profile.role==='admin'||['JIN201001','JIN210823'].includes(profile.employee_no)))return;
    $('certificateArchiveList').innerHTML='<p class="muted">簽呈證照載入中…</p>';
    $('standaloneCertificateList').innerHTML='<p class="muted">獨立證照載入中…</p>';
    const [linked,standalone]=await Promise.all([
      client.from('general_approval_attachments').select('id,request_id,file_name,storage_path,created_at').eq('file_category','certificate').order('created_at',{ascending:false}),
      client.from('certificate_archive').select('*').order('created_at',{ascending:false})
    ]);
    if(linked.error){$('certificateArchiveList').textContent='簽呈證照讀取失敗：'+linked.error.message;return;}
    if(standalone.error){$('standaloneCertificateList').textContent='獨立證照讀取失敗：'+standalone.error.message;return;}
    const ids=[...new Set((linked.data||[]).map(x=>x.request_id))];
    let requests=[];
    if(ids.length){
      const result=await client.from('general_approvals').select('id,document_no,applicant_name,department,subject').in('id',ids);
      if(result.error){$('certificateArchiveList').textContent='簽呈資料讀取失敗：'+result.error.message;return;}
      requests=result.data||[];
    }
    const byId=new Map(requests.map(x=>[x.id,x]));
    certificateArchiveRows=[];
    for(const f of (linked.data||[])){
      const signed=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)certificateArchiveRows.push({...f,...(byId.get(f.request_id)||{}),signed_url:signed.data.signedUrl});
    }
    standaloneCertificateRows=[];
    for(const f of (standalone.data||[])){
      const signed=await client.storage.from('certificate-archive-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)standaloneCertificateRows.push({...f,signed_url:signed.data.signedUrl});
    }
    renderCertificateArchive();
    renderStandaloneCertificates();
  }
  async function uploadStandaloneCertificates(event){
    event.preventDefault();
    const files=[...$('standaloneCertificateFiles').files];
    const allowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(!files.length){say('standaloneCertificateMessage','請先選擇證照檔案。');return;}
    if(files.some(f=>!allowed.test(f.name))){say('standaloneCertificateMessage','僅支援 PDF 或圖片格式。');return;}
    if(files.some(f=>f.size>10*1024*1024)){say('standaloneCertificateMessage','單一檔案不可超過 10MB。');return;}
    say('standaloneCertificateMessage','正在上傳…');
    const errors=[];
    for(const file of files){
      const extension=(file.name.match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase()||'bin';
      const path=currentUser.id+'/'+crypto.randomUUID()+'.'+extension;
      const uploaded=await client.storage.from('certificate-archive-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){errors.push(file.name+'：'+uploaded.error.message);continue;}
      const saved=await client.from('certificate_archive').insert({uploader_user_id:currentUser.id,uploader_employee_no:profile.employee_no,uploader_name:profile.full_name,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,note:$('standaloneCertificateNote').value.trim()||null});
      if(saved.error){errors.push(file.name+'：資料登錄失敗 '+saved.error.message);await client.storage.from('certificate-archive-files').remove([path]);}
    }
    $('standaloneCertificateForm').reset();
    say('standaloneCertificateMessage',errors.length?'部分上傳失敗：'+errors.join('；'):'證照已上傳並歸檔。');
    await loadCertificateArchive();
  }
  async function deleteStandaloneCertificate(id){
    if(!confirm('確定刪除此筆獨立證照歸檔？'))return;
    const row=standaloneCertificateRows.find(x=>x.id===id);
    if(!row)return;
    const removed=await client.storage.from('certificate-archive-files').remove([row.storage_path]);
    if(removed.error){alert('檔案刪除失敗：'+removed.error.message);return;}
    const deleted=await client.from('certificate_archive').delete().eq('id',id);
    if(deleted.error){alert('資料刪除失敗：'+deleted.error.message);return;}
    await loadCertificateArchive();
  }

  async function reviewGeneralApproval(id,decision){
    const note=prompt(decision==='approved'?'請填寫簽核意見：':'請填寫退回原因及補充說明：');
    if(note===null)return;
    if(!note.trim()){alert('請填寫簽核意見／退回原因。');return;}
    const {error}=await client.rpc('review_general_approval',{p_request_id:id,p_decision:decision,p_note:note.trim()});
    if(error){alert('簽核處理失敗：'+error.message);return;}
    $('generalApprovalDetailDialog').close();\n    await Promise.all([loadGeneralApprovals(),loadGeneralApprovalInbox()]);alert(decision==='approved'?'已完成本階段簽核。':'已退回上一階段，並保留退回說明。');
  }
  async function resubmitGeneralApproval(id){
    const desc=$('general-resubmit-'+id).value.trim();
    if(!desc){alert('請補充申請內容後再重新送出。');return;}
    const {error}=await client.rpc('resubmit_general_approval',{p_request_id:id,p_description:desc});
    if(error){alert('重新送簽失敗：'+error.message);return;}
    await loadGeneralApprovals();alert('已補充並送往下一簽核階段。');
  }
  function printGeneralApprovalDraft(){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    const value=id=>$(id).value||'';
    const amount=value('generalApprovalAmount');
    const taxType=value('generalApprovalTaxType');
    const amountText=amount?'
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amountText)+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(amount).toLocaleString('zh-TW')+'元整（'+taxType+'）':'—';
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amount?Number(amount).toLocaleString('zh-TW')+' 元':'—')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(r.amount).toLocaleString('zh-TW')+'元整（'+esc(r.tax_type||'未註明')+'）')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject)+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(r.description)+'</td></tr></table><h3>附件清單</h3><ul>'+((fileLinks.length?fileLinks.join(''):'<li>無附件</li>'))+'</ul><h3>簽核歷程及意見</h3><table><thead><tr><th>日期時間</th><th>簽核人</th><th>動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+logRows+'</tbody></table><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\/script></html>');
    win.document.close();
  }

  let certificateArchiveRows=[];
  let standaloneCertificateRows=[];
  function renderCertificateArchive(){
    const q=($('certificateArchiveSearch').value||'').trim().toLowerCase();
    const rows=certificateArchiveRows.filter(x=>[x.file_name,x.document_no,x.applicant_name,x.department,x.subject].some(v=>String(v||'').toLowerCase().includes(q)));
    $('certificateArchiveList').innerHTML='<p class="muted">共 '+rows.length+' 份簽呈附帶證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">'+esc(x.document_no||'未編號')+'｜'+esc(x.applicant_name||'')+'｜'+esc(x.department||'')+'</div><div>'+esc(x.subject||'')+'｜上傳時間：'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載證照</a></div></article>').join('')||'<p class="muted">目前沒有簽呈附帶證照。</p>';
  }
  function renderStandaloneCertificates(){
    const q=($('standaloneCertificateSearch').value||'').trim().toLowerCase();
    const rows=standaloneCertificateRows.filter(x=>[x.file_name,x.uploader_name,x.uploader_employee_no,x.note].some(v=>String(v||'').toLowerCase().includes(q)));
    $('standaloneCertificateList').innerHTML='<p class="muted">共 '+rows.length+' 份獨立歸檔證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">上傳人：'+esc(x.uploader_name)+'（'+esc(x.uploader_employee_no)+'）｜'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div>'+esc(x.note||'無備註')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載</a><button class="danger" type="button" data-delete-certificate="'+x.id+'">刪除</button></div></article>').join('')||'<p class="muted">目前沒有獨立歸檔證照。</p>';
    $('standaloneCertificateList').querySelectorAll('[data-delete-certificate]').forEach(b=>b.addEventListener('click',()=>deleteStandaloneCertificate(b.dataset.deleteCertificate)));
  }
  async function loadCertificateArchive(){
    if(!(profile.role==='admin'||['JIN201001','JIN210823'].includes(profile.employee_no)))return;
    $('certificateArchiveList').innerHTML='<p class="muted">簽呈證照載入中…</p>';
    $('standaloneCertificateList').innerHTML='<p class="muted">獨立證照載入中…</p>';
    const [linked,standalone]=await Promise.all([
      client.from('general_approval_attachments').select('id,request_id,file_name,storage_path,created_at').eq('file_category','certificate').order('created_at',{ascending:false}),
      client.from('certificate_archive').select('*').order('created_at',{ascending:false})
    ]);
    if(linked.error){$('certificateArchiveList').textContent='簽呈證照讀取失敗：'+linked.error.message;return;}
    if(standalone.error){$('standaloneCertificateList').textContent='獨立證照讀取失敗：'+standalone.error.message;return;}
    const ids=[...new Set((linked.data||[]).map(x=>x.request_id))];
    let requests=[];
    if(ids.length){
      const result=await client.from('general_approvals').select('id,document_no,applicant_name,department,subject').in('id',ids);
      if(result.error){$('certificateArchiveList').textContent='簽呈資料讀取失敗：'+result.error.message;return;}
      requests=result.data||[];
    }
    const byId=new Map(requests.map(x=>[x.id,x]));
    certificateArchiveRows=[];
    for(const f of (linked.data||[])){
      const signed=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)certificateArchiveRows.push({...f,...(byId.get(f.request_id)||{}),signed_url:signed.data.signedUrl});
    }
    standaloneCertificateRows=[];
    for(const f of (standalone.data||[])){
      const signed=await client.storage.from('certificate-archive-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)standaloneCertificateRows.push({...f,signed_url:signed.data.signedUrl});
    }
    renderCertificateArchive();
    renderStandaloneCertificates();
  }
  async function uploadStandaloneCertificates(event){
    event.preventDefault();
    const files=[...$('standaloneCertificateFiles').files];
    const allowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(!files.length){say('standaloneCertificateMessage','請先選擇證照檔案。');return;}
    if(files.some(f=>!allowed.test(f.name))){say('standaloneCertificateMessage','僅支援 PDF 或圖片格式。');return;}
    if(files.some(f=>f.size>10*1024*1024)){say('standaloneCertificateMessage','單一檔案不可超過 10MB。');return;}
    say('standaloneCertificateMessage','正在上傳…');
    const errors=[];
    for(const file of files){
      const extension=(file.name.match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase()||'bin';
      const path=currentUser.id+'/'+crypto.randomUUID()+'.'+extension;
      const uploaded=await client.storage.from('certificate-archive-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){errors.push(file.name+'：'+uploaded.error.message);continue;}
      const saved=await client.from('certificate_archive').insert({uploader_user_id:currentUser.id,uploader_employee_no:profile.employee_no,uploader_name:profile.full_name,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,note:$('standaloneCertificateNote').value.trim()||null});
      if(saved.error){errors.push(file.name+'：資料登錄失敗 '+saved.error.message);await client.storage.from('certificate-archive-files').remove([path]);}
    }
    $('standaloneCertificateForm').reset();
    say('standaloneCertificateMessage',errors.length?'部分上傳失敗：'+errors.join('；'):'證照已上傳並歸檔。');
    await loadCertificateArchive();
  }
  async function deleteStandaloneCertificate(id){
    if(!confirm('確定刪除此筆獨立證照歸檔？'))return;
    const row=standaloneCertificateRows.find(x=>x.id===id);
    if(!row)return;
    const removed=await client.storage.from('certificate-archive-files').remove([row.storage_path]);
    if(removed.error){alert('檔案刪除失敗：'+removed.error.message);return;}
    const deleted=await client.from('certificate_archive').delete().eq('id',id);
    if(deleted.error){alert('資料刪除失敗：'+deleted.error.message);return;}
    await loadCertificateArchive();
  }

  async function reviewGeneralApproval(id,decision){
    const note=prompt(decision==='approved'?'請填寫簽核意見：':'請填寫退回原因及補充說明：');
    if(note===null)return;
    if(!note.trim()){alert('請填寫簽核意見／退回原因。');return;}
    const {error}=await client.rpc('review_general_approval',{p_request_id:id,p_decision:decision,p_note:note.trim()});
    if(error){alert('簽核處理失敗：'+error.message);return;}
    $('generalApprovalDetailDialog').close();\n    await Promise.all([loadGeneralApprovals(),loadGeneralApprovalInbox()]);alert(decision==='approved'?'已完成本階段簽核。':'已退回上一階段，並保留退回說明。');
  }
  async function resubmitGeneralApproval(id){
    const desc=$('general-resubmit-'+id).value.trim();
    if(!desc){alert('請補充申請內容後再重新送出。');return;}
    const {error}=await client.rpc('resubmit_general_approval',{p_request_id:id,p_description:desc});
    if(error){alert('重新送簽失敗：'+error.message);return;}
    await loadGeneralApprovals();alert('已補充並送往下一簽核階段。');
  }
  function printGeneralApprovalDraft(){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    const value=id=>$(id).value||'';
    const amount=value('generalApprovalAmount');
    const taxType=value('generalApprovalTaxType');
    const amountText=amount?'
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amountText)+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(amount).toLocaleString('zh-TW')+'元整（'+taxType+'）':'—';
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amount?Number(amount).toLocaleString('zh-TW')+' 元':'—')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(r.amount).toLocaleString('zh-TW')+'元整（'+esc(r.tax_type||'未註明')+'）')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject||'')+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" style="white-space:pre-wrap">'+esc(r.description||'')+'</td></tr></table><h3>附件及證照</h3><ul>'+(attachments.length?attachments.join(''):'<li>無附件</li>')+'</ul><h3>完整簽核歷程</h3><table class="detail-table"><thead><tr><th>日期時間</th><th>簽核人</th><th>處理動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+(history||'<tr><td colspan="4">尚無簽核歷程</td></tr>')+'</tbody></table>';
  }
  async function loadGeneralApprovalInbox(){
    const target=$('generalApprovalInboxList');
    if(!target)return;
    target.innerHTML='<p class="muted">一般簽核待辦載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').eq('status','pending').order('created_at',{ascending:false});
    if(error){target.textContent='一般簽核待辦讀取失敗：'+error.message;return;}
    const rows=(data||[]).filter(r=>canReviewGeneral(r));
    generalApprovalCache=data||[];
    target.innerHTML=rows.map(r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status pending">待簽核</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div></article>';
    }).join('')||'<p class="muted">目前沒有一般簽核待辦。</p>';
    target.querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    target.querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    target.querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    target.querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
  }

  async function loadLeaveAttachmentLinks(root, requestId=null) {
    const targets=requestId?[root]:Array.from(root.querySelectorAll('[data-leave-files]'));
    for(const target of targets){
      const id=requestId||target.dataset.leaveFiles;
      const {data,error}=await client.from('leave_request_attachments').select('file_name,storage_path').eq('request_id',id).order('created_at');
      if(error){target.textContent='附件讀取失敗';continue;}
      if(!data?.length){target.textContent='附件：無';continue;}
      const links=await Promise.all(data.map(async file=>{
        const {data:signed,error:signError}=await client.storage.from('leave-request-files').createSignedUrl(file.storage_path,3600);
        return signError?esc(file.file_name)+'（無法開啟）':'<a target="_blank" rel="noopener" href="'+esc(signed.signedUrl)+'">'+esc(file.file_name)+'</a>';
      }));
      target.innerHTML='附件：'+links.join('、');
    }
  }

  let allLeaveRecordsCache = [];
  async function loadAllLeaveRecords() {
    if(profile.role!=='admin') { $('allLeaveRecordsList').textContent='僅管理者可查看全公司請假紀錄。'; return; }
    $('allLeaveRecordsList').textContent='載入中…';
    const {data,error}=await client.from('leave_requests')
      .select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department,employee_no)')
      .order('start_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('allLeaveRecordsList').textContent='讀取失敗：'+error.message;return;}
    allLeaveRecordsCache=data||[];
    const departments=[...new Set(allLeaveRecordsCache.map(r=>r.employee_profiles?.department||r.department).filter(Boolean))].sort();
    const dept=$('leaveRecordDepartment');
    const previous=dept.value;
    dept.innerHTML='<option value="">全部部門</option>'+departments.map(d=>'<option value="'+esc(d)+'">'+esc(d)+'</option>').join('');
    if(departments.includes(previous)) dept.value=previous;
    renderAllLeaveRecords();
  }
  function getFilteredLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    return allLeaveRecordsCache.filter(r=>{
      const p=r.employee_profiles||{};
      const name=p.full_name||'', no=p.employee_no||r.employee_no||'', dept=p.department||r.department||'';
      if(from && r.start_date<from) return false;
      if(to && r.start_date>to) return false;
      if(department && dept!==department) return false;
      if(status && r.status!==status) return false;
      if(keyword && ![name,no,dept,r.leave_type,r.reason].some(v=>String(v||'').toLowerCase().includes(keyword))) return false;
      return true;
    });
  }
  function exportLeaveRecordsExcel() {
    if(profile?.role!=='admin'){alert('僅管理者可匯出全公司請假報表。');return;}
    if(!window.XLSX){alert('Excel 元件尚未載入，請重新整理後再試。');return;}
    const rows=getFilteredLeaveRecords();
    const statusLabel=r=>{
      if(String(r.cancellation_status||'').startsWith('pending_cancel_')) return ({pending_cancel_supervisor:'待主管簽核取消',pending_cancel_admin:'待管理者簽核取消',pending_cancel_executive:'待經營管理層簽核取消'}[r.cancellation_status]||r.cancellation_status);
      if(r.cancellation_status==='cancelled') return '已取消';
      if(r.cancellation_status==='cancel_rejected') return '取消未核准';
      return statusText(r.status);
    };
    const data=rows.map(r=>{
      const p=r.employee_profiles||{};
      return {
        '員工編號':p.employee_no||r.employee_no||'',
        '員工姓名':p.full_name||'',
        '部門':p.department||r.department||'',
        '假別':r.leave_type||'',
        '開始日期':r.start_date||'',
        '開始時間':r.start_time||'',
        '結束日期':r.end_date||'',
        '結束時間':r.end_time||'',
        '請假時數':Number(r.hours||0),
        '請假事由':r.reason||'',
        '職務代理人':r.delegate_name||'',
        '簽核狀態':statusLabel(r),
        '主管簽核日期':r.supervisor_reviewed_at||'',
        '管理者簽核日期':r.admin_reviewed_at||'',
        '經營管理層簽核日期':r.executive_reviewed_at||'',
        '申請日期':r.created_at?new Date(r.created_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'',
        '取消申請原因':r.cancellation_reason||''
      };
    });
    const ws=XLSX.utils.json_to_sheet(data);
    ws['!cols']=[{wch:16},{wch:14},{wch:16},{wch:12},{wch:13},{wch:11},{wch:13},{wch:11},{wch:12},{wch:32},{wch:18},{wch:22},{wch:22},{wch:22},{wch:24},{wch:22},{wch:30}];
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,ws,'請假紀錄');
    const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    XLSX.writeFile(wb,'今絢企業_請假報表_'+today+'.xlsx');
  }

  function renderAllLeaveRecords() {
    const from=$('leaveRecordFrom').value, to=$('leaveRecordTo').value;
    const department=$('leaveRecordDepartment').value, status=$('leaveRecordStatus').value;
    const keyword=$('leaveRecordSearch').value.trim().toLowerCase();
    const rows=getFilteredLeaveRecords();
    $('allLeaveRecordsCount').textContent='共 '+rows.length+' 筆（全部 '+allLeaveRecordsCache.length+' 筆）';
    $('allLeaveRecordsList').innerHTML=rows.map(r=>{
      const p=r.employee_profiles||{};
      return '<div class="request-row"><div><b>'+esc(p.full_name||'員工')+'（'+esc(p.employee_no||r.employee_no||'')+'）</b><div class="muted">'+esc(p.department||r.department||'')+'｜'+esc(r.leave_type)+'</div><div class="muted">'+dateText(r.start_date)+' ～ '+dateText(r.end_date)+'</div><div class="muted leave-files" data-leave-files="'+r.id+'">附件載入中…</div></div><div>'+esc(r.hours)+' 小時</div><div><span class="status '+statusClass(r.status)+'">'+statusText(r.status)+'</span><div class="muted">'+esc(r.reason||'')+'</div></div><div class="muted">申請：'+(r.created_at?new Date(r.created_at).toLocaleDateString('zh-TW'):'—')+'</div></div>';
    }).join('')||'<p class="muted">沒有符合條件的請假紀錄。</p>';
    loadLeaveAttachmentLinks($('allLeaveRecordsList'));
  }

  async function loadLeaveBalanceStats() {
    $('leaveBalanceList').innerHTML='<p class="muted">統計資料載入中…</p>';
    const {data:people,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,department,is_active')
      .order('department').order('employee_no');
    if(error){$('leaveBalanceList').textContent='讀取員工資料失敗：'+error.message;return;}
    const ids=(people||[]).map(p=>p.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('leaveBalanceList').textContent='讀取特休異動紀錄失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    const active=(people||[]).filter(p=>p.is_active);
    const activeTotal=active.reduce((sum,p)=>sum+(totals[p.user_id]||0),0);
    $('leaveBalanceCount').textContent='在職員工 '+active.length+' 位';
    $('leaveBalanceTotal').textContent=activeTotal.toFixed(1).replace(/\.0$/,'');
    $('leaveBalanceList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">餘額依特休異動紀錄加總，包含年度給假、扣抵、調整及返還。</span><div><label style="display:inline-flex;align-items:center;gap:7px;margin:0 12px 0 0;font-weight:500"><input id="showInactiveLeaveBalances" type="checkbox" style="width:auto" ${includeInactiveLeaveBalances?'checked':''}>顯示停用員工</label><button class="secondary" id="refreshLeaveBalance" type="button">重新統計</button></div></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>目前剩餘特休</th><th>在職狀態</th></tr></thead>
        <tbody>${(people||[]).filter(p=>includeInactiveLeaveBalances||p.is_active).map(p=>`<tr>
          <td>${esc(p.employee_no)}</td><td><b>${esc(p.full_name)}</b></td><td>${esc(p.department||'—')}</td>
          <td><b>${(totals[p.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${p.is_active?'approved':'rejected'}">${p.is_active?'在職':'停用'}</span></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
    $('refreshLeaveBalance').addEventListener('click',loadLeaveBalanceStats);
    $('showInactiveLeaveBalances').addEventListener('change',e=>{includeInactiveLeaveBalances=e.target.checked;loadLeaveBalanceStats();});
  }

  async function loadEmployees() {
    const syncResult=await client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}});
    if(syncResult.error||syncResult.data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',syncResult.error||syncResult.data);
    const {data,error}=await client.from('employee_profiles')
      .select('user_id,employee_no,full_name,job_title,department,hire_date,role,is_active')
      .order('department').order('employee_no');
    if(error){$('employeeList').textContent='讀取失敗：'+error.message;return;}
    employeeCache=data||[];
    const ids=employeeCache.map(e=>e.user_id);
    const {data:ledger,error:ledgerError}=ids.length
      ? await client.from('leave_ledger').select('employee_user_id,hours').in('employee_user_id',ids)
      : {data:[],error:null};
    if(ledgerError){$('employeeList').textContent='讀取特休餘額失敗：'+ledgerError.message;return;}
    const totals={};
    (ledger||[]).forEach(x=>totals[x.employee_user_id]=(totals[x.employee_user_id]||0)+Number(x.hours));
    $('employeeList').innerHTML=`
      <div class="employee-toolbar"><span class="muted">共 ${employeeCache.length} 位員工｜特休餘額依異動紀錄加總</span><button class="primary" id="addEmployeeButton">＋ 新增員工</button></div>
      <div class="employee-table-wrap"><table class="employee-table">
        <thead><tr><th>員工</th><th>部門／職稱</th><th>權限</th><th>特休餘額</th><th>狀態</th><th>管理操作</th></tr></thead>
        <tbody>${employeeCache.map(e=>`<tr>
          <td><b>${esc(e.full_name)}</b><small>${esc(e.employee_no)}</small></td>
          <td>${esc(e.department)}<small>${esc(e.job_title||'—')}</small></td>
          <td>${esc(({admin:'管理者',department_manager:'部門主管',employee:'一般員工'})[e.role]||e.role)}</td>
          <td><b>${(totals[e.user_id]||0).toFixed(1).replace(/\.0$/,'')} 小時</b></td>
          <td><span class="status ${e.is_active?'approved':'rejected'}">${e.is_active?'在職':'停用'}</span></td>
          <td><div class="employee-actions">
            <button class="secondary" data-employee-edit="${e.user_id}">修改</button>
            <button class="secondary" data-employee-balance="${e.user_id}">調整特休</button>
            <button class="secondary" data-employee-reset-password="${e.user_id}">重設密碼</button>
            <button class="${e.is_active?'danger':'secondary'}" data-employee-toggle="${e.user_id}">${e.is_active?'停用':'恢復'}</button>
          </div></td>
        </tr>`).join('')}</tbody>
      </table></div>`;
  }
  const taipeiDate = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const taipeiDateTime = (value) => value ? new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)) : '—';

  async function loadOvertime() {
    const month=$('overtimeMonth').value||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}).slice(0,7);
    $('overtimeMonth').value=month;
    const start=month+'-01';
    const end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    $('overtimeList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('overtime_requests').select('*').gte('overtime_date',start).lt('overtime_date',end).order('overtime_date',{ascending:false}).order('created_at',{ascending:false});
    if(error){$('overtimeList').textContent='讀取加班紀錄失敗：'+error.message;return;}
    const rows=data||[];
    const approved=rows.filter(x=>x.status==='approved');
    const total=approved.reduce((n,x)=>n+Number(x.hours||0),0);
    const mine=approved.filter(x=>x.user_id===currentUser.id).reduce((n,x)=>n+Number(x.hours||0),0);
    $('overtimeCompanyTotal').textContent=profile.role==='admin'?total.toFixed(1):'—';
    $('overtimeMyTotal').textContent=mine.toFixed(1);
    $('overtimeCount').textContent=rows.length+' 筆';
    const canSeeTeam=profile.role==='admin'||profile.role==='department_manager';
    const employeeTotals={};
    approved.forEach(r=>{
      const key=r.employee_no||r.user_id;
      if(!employeeTotals[key]) employeeTotals[key]={employee_no:r.employee_no||'',name:r.employee_name||'',department:r.department||'',hours:0,count:0};
      employeeTotals[key].hours+=Number(r.hours||0);
      employeeTotals[key].count+=1;
    });
    const summaryRows=Object.values(employeeTotals).sort((x,y)=>y.hours-x.hours);
    $('overtimeEmployeeSummary').innerHTML=canSeeTeam
      ? (summaryRows.length
        ? '<div class="table-wrap"><table><thead><tr><th>員工編號</th><th>姓名</th><th>部門</th><th>本月核准加班合計</th><th>核准筆數</th></tr></thead><tbody>'+summaryRows.map(x=>'<tr><td>'+esc(x.employee_no)+'</td><td>'+esc(x.name)+'</td><td>'+esc(x.department)+'</td><td><b>'+x.hours.toFixed(2)+' 小時</b></td><td>'+x.count+'</td></tr>').join('')+'</tbody></table></div>'
        : '<p class="muted">本月份尚無已核准的加班紀錄。</p>')
      : '<p class="muted">個人加班合計：'+mine.toFixed(2)+' 小時。</p>';
    $('overtimeList').innerHTML=rows.map(r=>{
      const status={pending_admin:'待管理者核准',approved:'已核准',rejected:'未核准'}[r.status]||r.status;
      const actions=profile.role==='admin'&&r.status==='pending_admin'?'<div class="row-actions"><button class="primary" data-overtime-review="approved" data-id="'+r.id+'">核准</button><button class="danger" data-overtime-review="rejected" data-id="'+r.id+'">不核准</button></div>':'';
      return '<div class="request-row"><div><b>'+esc(r.employee_name)+'｜'+esc(r.employee_no)+'</b><div class="muted">'+esc(r.department)+'｜'+dateText(r.overtime_date)+' '+String(r.start_time).slice(0,5)+'～'+String(r.end_time).slice(0,5)+'</div><div class="muted">'+esc(r.reason)+'</div>'+(r.review_note?'<div class="muted">簽核意見：'+esc(r.review_note)+'</div>':'')+'</div><div><b>'+Number(r.hours).toFixed(2)+' 小時</b></div><div><span class="status '+(r.status==='approved'?'approved':r.status==='rejected'?'rejected':'pending')+'">'+status+'</span></div><div>'+actions+'</div></div>';
    }).join('')||'<p class="muted">本月份尚無加班申請紀錄。</p>';
  }
  $('overtimeForm').addEventListener('submit',async e=>{
    e.preventDefault();
    say('overtimeMessage','送出中…');
    const payload={user_id:currentUser.id,overtime_date:$('overtimeDate').value,start_time:$('overtimeStart').value,end_time:$('overtimeEnd').value,reason:$('overtimeReason').value.trim()};
    if(!payload.overtime_date||!payload.start_time||!payload.end_time||!payload.reason){say('overtimeMessage','請完整填寫加班日期、時間及原因。');return;}
    if(payload.end_time<=payload.start_time){say('overtimeMessage','結束時間必須晚於開始時間；跨日加班請分開申請。');return;}
    const {error}=await client.from('overtime_requests').insert(payload);
    if(error){say('overtimeMessage','送出失敗：'+error.message);return;}
    $('overtimeForm').reset();say('overtimeMessage','加班申請已送出，等待管理者核准。',true);await loadOvertime();
  });
  $('overtimeMonth').addEventListener('change',loadOvertime);
  $('overtimeList').addEventListener('click',async e=>{
    const b=e.target.closest('[data-overtime-review]');
    if(!b)return;
    if(profile.role!=='admin'){alert('僅管理者可以核准加班申請。');return;}
    const note=prompt('簽核意見（可留空）：')||'';
    b.disabled=true;
    const {error}=await client.rpc('review_overtime_request',{p_request_id:b.dataset.id,p_decision:b.dataset.overtimeReview,p_review_note:note});
    if(error){alert('簽核失敗：'+error.message);b.disabled=false;return;}
    await loadOvertime();
  });

  async function loadAttendance() {
    const today=taipeiDate();
    $('attendanceToday').textContent=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'long',day:'numeric',weekday:'long'}).format(new Date());
    $('attendanceMonthFilter').value=$('attendanceMonthFilter').value||today.slice(0,7);
    const month=$('attendanceMonthFilter').value;
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    const {data:mine,error:mineError}=await client.from('attendance_records').select('*').eq('user_id',currentUser.id).gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false});
    if(mineError){$('myAttendanceList').textContent='讀取失敗：'+mineError.message;return;}
    const todayRecord=(mine||[]).find(r=>r.work_date===today);
    $('attendanceStatus').textContent=!todayRecord?'尚未上班打卡':todayRecord.check_out_at?'已完成今日上下班打卡':'已上班打卡，尚未下班';
    $('clockInButton').disabled=!!todayRecord;
    $('clockOutButton').disabled=!todayRecord||!!todayRecord.check_out_at;
    $('myAttendanceList').innerHTML=(mine||[]).map(r=>`<div class="attendance-row"><div><b>${dateText(r.work_date)}</b><small>${r.work_date===today?'今日':''}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`).join('')||'<p class="muted">目前沒有打卡紀錄。</p>';
    const canViewTeam=['admin','department_manager'].includes(profile.role);
    $('attendanceAdminSection').classList.toggle('hidden',!canViewTeam);
    if(canViewTeam) await loadTeamAttendance();
  }
  async function loadTeamAttendance() {
    const month=$('attendanceMonthFilter').value||taipeiDate().slice(0,7);
    const monthStart=month+'-01';
    const monthEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),1)).toISOString().slice(0,10);
    let query=client.from('attendance_records').select('*').gte('work_date',monthStart).lt('work_date',monthEnd).order('work_date',{ascending:false}).order('department').order('employee_no');
    if(profile.role==='department_manager') query=query.eq('department',profile.department);
    const [{data:records,error},{data:people, error:peopleError}]=await Promise.all([
      query,
      client.from('employee_profiles').select('user_id,full_name,employee_no,department')
    ]);
    if(error||peopleError){$('attendanceTeamList').textContent='讀取失敗：'+(error||peopleError).message;return;}
    const byId=Object.fromEntries((people||[]).map(p=>[p.user_id,p]));
    $('attendanceTeamList').innerHTML=(records||[]).map(r=>{
      const person=byId[r.user_id]||{};
      return `<div class="attendance-row"><div><b>${esc(person.full_name||r.employee_no)}</b><small>${esc(r.employee_no)}｜${esc(r.department)}</small></div><div><span class="muted">上班</span><b>${taipeiDateTime(r.check_in_at)}</b></div><div><span class="muted">下班</span><b>${taipeiDateTime(r.check_out_at)}</b></div><div><span class="status ${r.check_out_at?'approved':'pending'}">${r.check_out_at?'已完成':'未下班'}</span></div></div>`;
    }).join('')||'<p class="muted">該日期尚無打卡紀錄。</p>';
  }
  function previousTaipeiMonth(){const d=new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Taipei'}));d.setDate(1);d.setMonth(d.getMonth()-1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');}
  function archiveMonthRange(month){const a=month.split('-').map(Number);return {start:month+'-01',end:new Date(Date.UTC(a[0],a[1],1)).toISOString().slice(0,10)};}
  function archiveTaipeiTime(v){return v?new Date(v).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'';}
  async function loadAttendanceArchive(){
    if(profile?.role!=='admin'){goto('overview');return;}
    if(!$('attendanceArchiveMonth').value)$('attendanceArchiveMonth').value=previousTaipeiMonth();
    const month=$('attendanceArchiveMonth').value,range=archiveMonthRange(month);
    const nowMonth=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
    if(month>=nowMonth){say('attendanceArchiveMessage','只能歸檔已結束的月份，請選擇上個月或更早月份。');$('downloadAttendanceArchive').disabled=true;return;}
    $('downloadAttendanceArchive').disabled=true;$('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage','正在整理全體員工出勤資料…');
    const [pr,lr]=await Promise.all([client.from('employee_profiles').select('user_id,employee_no,full_name,department,is_active').eq('is_active',true).order('department').order('employee_no'),client.from('attendance_archive_logs').select('*').order('archive_month',{ascending:false})]);
    if(pr.error||lr.error){say('attendanceArchiveMessage','讀取歸檔資料失敗：'+(pr.error||lr.error).message);return;}
    const records=[];for(let offset=0;;offset+=1000){const r=await client.from('attendance_records').select('*').gte('work_date',range.start).lt('work_date',range.end).order('work_date').order('employee_no').range(offset,offset+999);if(r.error){say('attendanceArchiveMessage','讀取打卡紀錄失敗：'+r.error.message);return;}records.push(...(r.data||[]));if(!r.data||r.data.length<1000)break;}
    const people=pr.data||[],byId=Object.fromEntries(people.map(p=>[p.user_id,p]));
    const rows=records.map(r=>{const p=byId[r.user_id]||{},a=[];if(!r.check_in_at)a.push('缺少上班打卡');if(!r.check_out_at)a.push('缺少下班打卡');return {'員工編號':r.employee_no||p.employee_no||'','員工姓名':p.full_name||'','部門':r.department||p.department||'','出勤日期':r.work_date||'','上班打卡時間':archiveTaipeiTime(r.check_in_at),'下班打卡時間':archiveTaipeiTime(r.check_out_at),'上班GPS緯度':r.check_in_latitude??'','上班GPS經度':r.check_in_longitude??'','上班定位精度(公尺)':r.check_in_accuracy??'','上班距公司距離(公尺)':r.check_in_distance_m??'','下班GPS緯度':r.check_out_latitude??'','下班GPS經度':r.check_out_longitude??'','下班定位精度(公尺)':r.check_out_accuracy??'','下班距公司距離(公尺)':r.check_out_distance_m??'','異常提示':a.join('；')};});
    const sm=new Map(people.map(p=>[p.employee_no,{'員工編號':p.employee_no,'員工姓名':p.full_name,'部門':p.department,'出勤紀錄天數':0,'缺少上班打卡':0,'缺少下班打卡':0,'完整打卡天數':0}]));
    records.forEach(r=>{const p=byId[r.user_id],s=p&&sm.get(p.employee_no);if(!s)return;s['出勤紀錄天數']++;if(!r.check_in_at)s['缺少上班打卡']++;if(!r.check_out_at)s['缺少下班打卡']++;if(r.check_in_at&&r.check_out_at)s['完整打卡天數']++;});
    const done=(lr.data||[]).find(x=>String(x.archive_month).slice(0,7)===month);attendanceArchiveCache={month,rows,summary:[...sm.values()],people,done};attendanceArchiveConfirmed=false;
    $('attendanceArchiveRows').textContent=String(rows.length);$('attendanceArchiveEmployees').textContent=String(people.length);$('attendanceArchiveAnomalies').textContent=String(rows.filter(x=>x['異常提示']).length);$('attendanceArchiveStatus').value=done?'已確認歸檔｜'+archiveTaipeiTime(done.confirmed_at):'尚未確認歸檔';$('downloadAttendanceArchive').disabled=false;
    $('confirmAttendanceArchive').disabled=true;say('attendanceArchiveMessage',done?'此月份已有歸檔確認紀錄；仍可重新下載備份。':'資料整理完成。請下載 Excel 並確認已存入指定硬碟及資料夾。',true);
    $('attendanceArchiveHistory').innerHTML=(lr.data||[]).map(x=>'<div class="request-row"><div><b>'+esc(String(x.archive_month).slice(0,7))+'</b><small>'+esc(x.file_name)+'</small></div><div>'+Number(x.row_count)+' 筆紀錄</div><div>'+esc(x.confirmed_employee_no)+'</div><div><span class="status approved">已確認</span></div></div>').join('')||'<p class="muted">尚無已確認的歸檔月份。</p>';
  }
  async function downloadAttendanceArchive(){if(!attendanceArchiveCache||!window.XLSX){say('attendanceArchiveMessage','Excel 模組尚未載入或資料尚未整理完成。');return;}const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',wb=XLSX.utils.book_new(),d=XLSX.utils.json_to_sheet(c.rows),s=XLSX.utils.json_to_sheet(c.summary);d['!cols']=[{wch:14},{wch:12},{wch:14},{wch:14},{wch:22},{wch:22},{wch:15},{wch:15},{wch:18},{wch:20},{wch:15},{wch:15},{wch:18},{wch:20},{wch:24}];XLSX.utils.book_append_sheet(wb,d,'每日打卡明細');XLSX.utils.book_append_sheet(wb,s,'員工月統計');try{const bytes=XLSX.write(wb,{bookType:'xlsx',type:'array'}),blob=new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});if(window.showSaveFilePicker){const handle=await window.showSaveFilePicker({suggestedName:name,types:[{description:'Excel 活頁簿',accept:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['.xlsx']}}]});const writable=await handle.createWritable();await writable.write(blob);await writable.close();}else{XLSX.writeFile(wb,name);}attendanceArchiveConfirmed=true;$('confirmAttendanceArchive').disabled=!!c.done;say('attendanceArchiveMessage',window.showSaveFilePicker?'檔案已儲存。請確認位置無誤後，再按「我已儲存檔案，確認完成歸檔」。':'已啟動 Excel 下載。請在瀏覽器下載設定中選擇儲存位置，確認檔案已存妥後再按「我已儲存檔案，確認完成歸檔」。',true);}catch(e){if(e&&e.name==='AbortError'){say('attendanceArchiveMessage','您已取消儲存，尚未完成下載或歸檔。');return;}say('attendanceArchiveMessage','Excel 儲存失敗：'+(e.message||e));}}
  async function confirmAttendanceArchive(){if(!attendanceArchiveCache||!attendanceArchiveConfirmed){say('attendanceArchiveMessage','請先下載 Excel，並確認檔案已儲存完成。');return;}if(attendanceArchiveCache.done){say('attendanceArchiveMessage','此月份已經確認歸檔，不需重複登記。',true);return;}if(!confirm('請再次確認 Excel 檔案已儲存至指定硬碟及資料夾。確認後將登記本月份已完成歸檔。'))return;const c=attendanceArchiveCache,[y,m]=c.month.split('-'),name=y+'年'+m+'月全體員工出勤紀錄.xlsx',r=await client.from('attendance_archive_logs').insert({archive_month:c.month+'-01',file_name:name,row_count:c.rows.length,employee_count:c.people.length,confirmed_by:currentUser.id,confirmed_employee_no:profile.employee_no});if(r.error){say('attendanceArchiveMessage','歸檔確認登記失敗：'+r.error.message);return;}say('attendanceArchiveMessage','已完成本月份歸檔確認。系統只記錄確認資訊，不會刪除原始打卡資料。',true);await loadAttendanceArchive();}
  function getPunchLocation() {
    return new Promise((resolve,reject)=>{
      if(!navigator.geolocation){reject(new Error('此裝置或瀏覽器不支援 GPS 定位，無法打卡。'));return;}
      navigator.geolocation.getCurrentPosition(
        position=>{
          const {latitude,longitude,accuracy}=position.coords;
          if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||!Number.isFinite(accuracy)){
            reject(new Error('無法取得有效 GPS 座標，請確認定位功能後重試。'));return;
          }
          resolve({p_latitude:latitude,p_longitude:longitude,p_accuracy:accuracy});
        },
        error=>{
          const messages={
            1:'您尚未允許定位權限，請在瀏覽器設定允許此網站使用位置後再打卡。',
            2:'目前無法取得 GPS 位置，請確認裝置定位已開啟並移至訊號較佳處。',
            3:'GPS 定位逾時，請稍後重試。'
          };
          reject(new Error(messages[error.code]||'GPS 定位失敗，無法打卡。'));
        },
        {enableHighAccuracy:true,timeout:20000,maximumAge:0}
      );
    });
  }
  async function clockAction(action) {
    const button=$(action==='clock_in'?'clockInButton':'clockOutButton');
    button.disabled=true;
    try {
      const location=await getPunchLocation();
      const {error}=await client.rpc(action,location);
      if(error) throw error;
      alert(action==='clock_in'?'上班打卡成功。':'下班打卡成功。');
    } catch(error) {
      alert('打卡失敗：'+(error.message||'請確認定位權限及公司打卡範圍。'));
    } finally {
      await loadAttendance();
    }
  }
  $('clockInButton').addEventListener('click',()=>clockAction('clock_in'));
  $('clockOutButton').addEventListener('click',()=>clockAction('clock_out'));
  $('attendanceRefreshButton').addEventListener('click',loadTeamAttendance);
  $('attendanceMonthFilter').addEventListener('change',loadAttendance);
  function openEmployeeEdit(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('employeeEditUserId').value=e.user_id;
    $('employeeEditNo').value=e.employee_no;
    $('employeeEditName').value=e.full_name;
    $('employeeEditTitle').value=e.job_title||'';
    $('employeeEditDepartment').value=e.department;
    $('employeeEditHireDate').value=e.hire_date||'';
    $('employeeEditRole').value=e.role;
    $('employeeEditMessage').textContent='';
    $('employeeEditDialog').showModal();
  }
  function openEmployeeBalance(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    $('balanceEmployeeId').value=e.user_id;
    $('balanceEmployeeName').textContent=e.full_name+'（'+e.employee_no+'）';
    $('balanceHours').value='';
    $('balanceNote').value='';
    $('balanceMessage').textContent='';
    $('employeeBalanceDialog').showModal();
  }
  async function saveEmployeeEdit(ev) {
    ev.preventDefault();
    const id=$('employeeEditUserId').value;
    const payload={full_name:$('employeeEditName').value.trim(),job_title:$('employeeEditTitle').value.trim(),
      department:$('employeeEditDepartment').value.trim(),hire_date:$('employeeEditHireDate').value||null,
      role:$('employeeEditRole').value,updated_at:new Date().toISOString()};
    if(!payload.full_name||!payload.department){say('employeeEditMessage','姓名及部門不可空白。');return;}
    if(id===currentUser.id && (!profile.is_active || payload.role!=='admin')){say('employeeEditMessage','不可停用自己或移除自己的管理者權限。');return;}
    const {error}=await client.from('employee_profiles').update(payload).eq('user_id',id);
    if(error){say('employeeEditMessage','儲存失敗：'+error.message);return;}
    $('employeeEditDialog').close(); await loadEmployees();
    if(id===currentUser.id){await loadProfile();}
  }
  async function saveEmployeeBalance(ev) {
    ev.preventDefault();
    const id=$('balanceEmployeeId').value, hours=Number($('balanceHours').value), note=$('balanceNote').value.trim();
    if(!Number.isFinite(hours)||hours===0||!note){say('balanceMessage','請輸入非 0 時數及異動原因。');return;}
    const {error}=await client.rpc('adjust_employee_leave_balance',{p_employee_user_id:id,p_hours:hours,p_note:note});
    if(error){say('balanceMessage','調整失敗：'+error.message);return;}
    $('employeeBalanceDialog').close(); await loadEmployees();
  }
  async function toggleEmployee(id) {
    const e=employeeCache.find(x=>x.user_id===id); if(!e)return;
    if(id===currentUser.id){alert('為避免管理者將自己停用，不能在此操作自己的帳號。');return;}
    const action=e.is_active?'停用':'恢復';
    if(!confirm(`確定要${action}「${e.full_name}」嗎？`))return;
    const {data,error}=await client.functions.invoke('manage-employee-status',{body:{user_id:id,active:!e.is_active}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try{const response=error.context;if(response&&typeof response.clone==='function'){const body=await response.clone().json();detail=body?.error||detail;}}catch(_){}
      alert(action+'失敗：'+detail);
      await loadEmployees();
      return;
    }
    if(data?.success!==true){alert(action+'失敗：'+(data?.error||'伺服器未確認操作結果'));return;}
    alert('已'+action+'「'+e.full_name+'」的帳號。'+(!e.is_active?'該員工必須重新登入才能使用系統。':''));
    await loadEmployees();
  }
  $('employeeList').addEventListener('click',e=>{
    if(e.target.closest('#addEmployeeButton')) { openAddEmployee(); return; }
    const edit=e.target.closest('[data-employee-edit]');
    const balance=e.target.closest('[data-employee-balance]');
    const toggle=e.target.closest('[data-employee-toggle]');
    const reset=e.target.closest('[data-employee-reset-password]');
    if(edit)openEmployeeEdit(edit.dataset.employeeEdit);
    if(balance)openEmployeeBalance(balance.dataset.employeeBalance);
    if(toggle)toggleEmployee(toggle.dataset.employeeToggle);
    if(reset)resetEmployeePassword(reset.dataset.employeeResetPassword);
  });
  async function resetEmployeePassword(id) {
    const employee=employeeCache.find(x=>x.user_id===id); if(!employee)return;
    if(id===currentUser.id){alert('不能透過此功能重設自己的密碼。');return;}
    if(!confirm('確定將「'+employee.full_name+'」的初始密碼重設為員工編號「'+employee.employee_no+'」嗎？重設後首次登入會要求修改密碼。'))return;
    const {data,error}=await client.functions.invoke('reset-employee-password',{body:{user_id:id}});
    if(error){
      let detail=data?.error||error.message||'未知錯誤';
      try {
        const response=error.context;
        if(response && typeof response.clone==='function'){
          const body=await response.clone().json();
          detail=body?.error ? body.error+(body.reason?'\n原因：'+body.reason:'')+(body.role?'\n目前權限：'+body.role:'')+(body.is_active!==undefined?'\n帳號啟用狀態：'+body.is_active:'') : JSON.stringify(body);
        }
      } catch {}
      alert('密碼重設失敗：\n'+detail);
      return;
    }
    const confirmedName=data?.fullName||data?.full_name||employee.full_name;
    const confirmedNo=data?.employeeNo||data?.employee_no||employee.employee_no;
    if(data?.success!==true){alert('密碼重設尚未完成，請勿交付初始密碼。\n'+(data?.error||'請稍後再試'));return;}
    alert('密碼已成功重設。\n員工：'+confirmedName+'\n登入帳號：'+confirmedNo.toLowerCase()+'@jinshiuan.local\n初始密碼：'+confirmedNo+'\n請員工首次登入後立即修改密碼。');
  }
  function openAddEmployee() {
    $('addEmployeeForm').reset();
    $('newEmployeeLeave').value='0';
    $('addEmployeeMessage').textContent='';
    $('addEmployeeDialog').showModal();
  }
  async function saveNewEmployee(ev) {
    ev.preventDefault();
    const payload={
      employee_no:$('newEmployeeNo').value.trim().toUpperCase(),
      full_name:$('newEmployeeName').value.trim(),
      job_title:$('newEmployeeTitle').value.trim(),
      department:$('newEmployeeDepartment').value.trim(),
      hire_date:$('newEmployeeHireDate').value||null,
      role:$('newEmployeeRole').value,
      initial_leave_hours:Number($('newEmployeeLeave').value||0)
    };
    if(!/^[A-Z0-9-]{4,30}$/.test(payload.employee_no)){say('addEmployeeMessage','員工編號請使用 4～30 位英文字母、數字或連字號。');return;}
    if(!payload.full_name||!payload.department){say('addEmployeeMessage','姓名及部門不可空白。');return;}
    if(!Number.isFinite(payload.initial_leave_hours)||payload.initial_leave_hours<0){say('addEmployeeMessage','初始特休時數不可小於 0。');return;}
    const button=$('saveNewEmployee');
    button.disabled=true; button.textContent='建立中…';
    const {data,error}=await client.functions.invoke('create-employee',{body:payload});
    button.disabled=false; button.textContent='建立員工帳號';
    if(error){say('addEmployeeMessage','建立失敗：'+(data?.error||error.message));return;}
    $('addEmployeeDialog').close();
    alert('員工建立成功！\n登入帳號：'+data.account+'\n初始密碼：'+data.initialPassword+'\n請妥善交付員工，首次登入必須修改密碼。');
    await loadEmployees();
  }
  $('employeeEditForm').addEventListener('submit',saveEmployeeEdit);
  $('addEmployeeForm').addEventListener('submit',saveNewEmployee);
  $('cancelAddEmployee').addEventListener('click',()=>$('addEmployeeDialog').close());
  $('employeeBalanceForm').addEventListener('submit',saveEmployeeBalance);
  $('cancelEmployeeEdit').addEventListener('click',()=>$('employeeEditDialog').close());
  $('cancelEmployeeBalance').addEventListener('click',()=>$('employeeBalanceDialog').close());
  let reviewingCancellation=false;
  async function requestCancellation(id) {
    const reason=prompt('請填寫取消原因：');
    if(reason===null) return;
    if(!reason.trim()){alert('請填寫取消原因。');return;}
    const {error}=await client.rpc('request_leave_cancellation',{p_request_id:id,p_reason:reason.trim()});
    if(error){alert('取消申請失敗：'+error.message);return;}
    await loadRequests();
    await loadOverview();
    alert('取消申請已送出。尚未核准的假單會直接取消；已核准假單將依原簽核流程審核。');
  }
  async function openReview(id) {
    const {data,error}=await client.from('leave_requests').select('*, employee_profiles!leave_requests_employee_profile_fk(full_name,department)').eq('id',id).single();
    if(error){alert(error.message);return;}
    reviewingCancellation=String(data.cancellation_status||'').startsWith('pending_cancel_');
    reviewStage=data.status;
    $('reviewRequestId').value=id;
    $('reviewTitle').textContent=(data.employee_profiles?.full_name||'員工')+'｜'+data.leave_type+'｜'+data.hours+' 小時'+(reviewingCancellation?'｜取消申請':'');
    $('reviewNote').value='';
    const attachmentBox=$('reviewLeaveAttachments');
    if(attachmentBox){attachmentBox.innerHTML='<span class="muted">附件載入中…</span>';loadLeaveAttachmentLinks(attachmentBox,id);}
    $('reviewDialog').showModal();
  }
  async function submitReview(decision) {
    const id=$('reviewRequestId').value;
    const rpcName=reviewingCancellation?'review_leave_cancellation':'review_leave_request';
    const {error}=await client.rpc(rpcName,{p_request_id:id,p_decision:decision,p_review_note:$('reviewNote').value||''});
    if(error){say('reviewMessage','處理失敗：'+error.message);return;}
    $('reviewDialog').close();
    await loadApprovals();
    await loadOverview();
  }

  let generalApprovalCache=[];
  const generalStageLabel={supervisor:'部門主管簽核',admin:'管理者簽核',executive:'經營管理簽核',applicant:'待申請人補充',completed:'已結案'};
  function isGeneralSupervisor(r){return (profile.role==='department_manager'&&profile.department===r.department)||(profile.role==='admin'&&r.department==='業務部'&&!['JIN201001','JIN210823'].includes(profile.employee_no));}
  function canReviewGeneral(r){
    if(r.status!=='pending') return false;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    if(r.current_stage==='executive') return ['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  function canResubmitGeneral(r){
    if(r.status!=='returned') return false;
    if(r.current_stage==='applicant') return r.applicant_user_id===currentUser.id;
    if(r.current_stage==='supervisor') return isGeneralSupervisor(r);
    if(r.current_stage==='admin') return profile.role==='admin'&&!['JIN201001','JIN210823'].includes(profile.employee_no);
    return false;
  }
  async function loadGeneralApprovalNumbers(){
    const select=$('generalApprovalNo');
    const previous=select.value;
    select.innerHTML='<option value="">請選擇簽呈單號</option>';
    const {data:usedData,error}=await client.rpc('get_used_general_approval_numbers');
    if(error){select.innerHTML='<option value="">單號載入失敗：'+esc(error.message)+'</option>';return;}
    const used=new Set(usedData||[]);
    for(let n=1;n<=9999;n++){
      const no='JIS-2027'+String(n).padStart(4,'0');
      const option=document.createElement('option');
      option.value=no;
      option.textContent=used.has(no)?no+'（已使用）':no;
      if(used.has(no)){option.disabled=true;option.style.backgroundColor='#111';option.style.color='#fff';}
      select.appendChild(option);
    }
    if(previous&&!used.has(previous))select.value=previous;
  }
  async function loadGeneralApprovals(){
    await loadGeneralApprovalNumbers();
    $('generalApprovalDate').value=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
    $('generalApprovalApplicant').value=profile.full_name;
    $('generalApprovalDepartment').value=profile.department;
    $('generalApprovalList').innerHTML='<p class="muted">資料載入中…</p>';
    const {data,error}=await client.from('general_approvals').select('*').order('created_at',{ascending:false});
    if(error){$('generalApprovalList').textContent='讀取失敗：'+error.message;return;}
    generalApprovalCache=data||[];
    const completed=generalApprovalCache.filter(r=>r.status==='approved');
    const own=generalApprovalCache.filter(r=>r.applicant_user_id===currentUser.id&&r.status!=='approved');
    const inbox=generalApprovalCache.filter(r=>r.applicant_user_id!==currentUser.id&&(canReviewGeneral(r)||canResubmitGeneral(r)));
    const renderCard=r=>{
      const stage=generalStageLabel[r.current_stage]||r.current_stage;
      const status=r.status==='approved'?'已核准結案':r.status==='returned'?'已退回補充':'簽核中';
      const buttons=canReviewGeneral(r)?'<div class="row-actions"><button class="primary" data-general-approve="'+r.id+'">同意</button><button class="danger" data-general-return="'+r.id+'">退回上一關</button></div>':'';
      const resubmit=canResubmitGeneral(r)?'<label>補充內容<textarea id="general-resubmit-'+r.id+'" rows="3">'+esc(r.description)+'</textarea></label><button class="primary" data-general-resubmit="'+r.id+'">補充後重新送簽</button>':'';
      return '<article class="request-row" style="display:block;margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><b>'+esc(r.document_no||'未編號')+'｜'+esc(r.subject)+'</b><span class="status '+(r.status==='approved'?'approved':'pending')+'">'+status+'</span></div><div class="muted">'+esc(r.applicant_name)+'｜'+esc(r.department)+'｜'+esc(r.category)+'｜'+new Date(r.created_at).toLocaleString('zh-TW')+'</div><div>目前階段：'+stage+(r.amount!==null?'｜金額：'+Number(r.amount).toLocaleString('zh-TW')+' 元':'')+'</div><p style="white-space:pre-wrap">'+esc(r.description)+'</p><div data-general-files="'+r.id+'">附件載入中…</div><div class="row-actions"><button class="secondary" data-general-detail="'+r.id+'">開啟完整簽核表</button><button class="secondary" data-general-print="'+r.id+'">列印簽核單</button></div>'+buttons+resubmit+'<details style="margin-top:10px"><summary>查看簽核歷程</summary><div class="muted" data-general-logs="'+r.id+'">載入中…</div></details></article>';
    };
    $('generalApprovalList').innerHTML='<h3>待我簽核（'+inbox.length+'）</h3>'+(inbox.map(renderCard).join('')||'<p class="muted">目前沒有待簽核案件。</p>')+'<hr><h3>我的申請（'+own.length+'）</h3>'+(own.map(renderCard).join('')||'<p class="muted">尚無申請紀錄。</p>')+'<hr><h3>已完成簽核紀錄（'+completed.length+'）</h3><p class="muted">以下為目前帳號依系統權限可查閱的已核准結案案件；可開啟簽核歷程或列印完整簽核單。</p>'+(completed.map(renderCard).join('')||'<p class="muted">目前尚無已完成簽核紀錄。</p>');
    $('generalApprovalList').querySelectorAll('[data-general-detail]').forEach(b=>b.addEventListener('click',()=>openGeneralApprovalDetail(b.dataset.generalDetail)));
    $('generalApprovalList').querySelectorAll('[data-general-print]').forEach(b=>b.addEventListener('click',()=>printGeneralApproval(b.dataset.generalPrint)));
    $('generalApprovalList').querySelectorAll('[data-general-files]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_attachments').select('*').eq('request_id',el.dataset.generalFiles).eq('file_category','general').order('created_at');
      if(error){el.textContent='附件讀取失敗：'+error.message;return;}
      if(!data?.length){el.innerHTML='<span class="muted">無附件</span>';return;}
      const links=await Promise.all(data.map(async file=>{
        const signed=await client.storage.from('general-approval-files').createSignedUrl(file.storage_path,3600);
        return signed.error?'<span>'+esc(file.file_name)+'（無法開啟）</span>':'<a target="_blank" rel="noopener" href="'+signed.data.signedUrl+'">'+esc(file.file_name)+'</a>';
      }));
      el.innerHTML='<div class="muted">附件：'+links.join('、')+'</div>';
    });
    $('generalApprovalList').querySelectorAll('[data-general-approve]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalApprove,'approved')));
    $('generalApprovalList').querySelectorAll('[data-general-return]').forEach(b=>b.addEventListener('click',()=>reviewGeneralApproval(b.dataset.generalReturn,'returned')));
    $('generalApprovalList').querySelectorAll('[data-general-resubmit]').forEach(b=>b.addEventListener('click',()=>resubmitGeneralApproval(b.dataset.generalResubmit)));
    $('generalApprovalList').querySelectorAll('[data-general-logs]').forEach(async el=>{
      const {data,error}=await client.from('general_approval_logs').select('*').eq('request_id',el.dataset.generalLogs).order('created_at');
      el.textContent=error?'歷程讀取失敗：'+error.message:(data||[]).map(x=>new Date(x.created_at).toLocaleString('zh-TW')+'｜'+x.actor_name+'｜'+({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'重新送簽'}[x.action]||x.action)+'｜'+(x.note||'')).join('\n')||'尚無歷程';
      el.style.whiteSpace='pre-wrap';
    });
  }
  async function printGeneralApproval(id){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    win.document.write('<p style="font-family:sans-serif;padding:24px">正在整理簽核單…</p>');
    const r=generalApprovalCache.find(x=>x.id===id);
    if(!r){win.close();alert('找不到申請資料，請重新整理。');return;}
    const [{data:logs,error:logError},{data:files,error:fileError}]=await Promise.all([
      client.from('general_approval_logs').select('*').eq('request_id',id).order('created_at'),
      client.from('general_approval_attachments').select('*').eq('request_id',id).eq('file_category','general').order('created_at')
    ]);
    if(logError||fileError){win.document.body.innerHTML='<p>讀取列印資料失敗：'+esc(logError?.message||fileError?.message)+'</p>';return;}
    const fileLinks=await Promise.all((files||[]).map(async f=>{
      const {data,error}=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      return '<li>'+esc(f.file_name)+(error?'（無法取得檔案連結）':' — <a href="'+data.signedUrl+'">開啟附件</a>')+'</li>';
    }));
    const logRows=(logs||[]).map(x=>'<tr><td>'+new Date(x.created_at).toLocaleString('zh-TW')+'</td><td>'+esc(x.actor_name)+'</td><td>'+esc(({submitted:'提出申請',approved:'同意',returned:'退回',resubmitted:'補充後重新送簽'}[x.action]||x.action))+'</td><td>'+esc(x.note||'')+'</td></tr>').join('');
    const status=r.status==='approved'?'已核准結案':r.status==='returned'?'退回補充':'簽核中';
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>一般簽核單 - '+esc(r.subject)+'</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:8px;text-align:left;vertical-align:top}th{width:18%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:80px}.muted{color:#555}@media print{body{margin:12mm}a{color:#000;text-decoration:none}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單</h1><table><tr><th>簽呈單號</th><td>'+esc(r.document_no||'未編號')+'</td><th>申請日期</th><td>'+new Date(r.created_at).toLocaleDateString('zh-TW')+'</td><th>目前狀態</th><td>'+status+'</td></tr><tr><th>申請人</th><td>'+esc(r.applicant_name)+'</td><th>部門</th><td>'+esc(r.department)+'</td></tr><tr><th>申請類別</th><td>'+esc(r.category)+'</td><th>申請金額</th><td>'+(r.amount===null?'—':Number(r.amount).toLocaleString('zh-TW')+' 元')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(r.subject)+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(r.description)+'</td></tr></table><h3>附件清單</h3><ul>'+((fileLinks.length?fileLinks.join(''):'<li>無附件</li>'))+'</ul><h3>簽核歷程及意見</h3><table><thead><tr><th>日期時間</th><th>簽核人</th><th>動作</th><th>簽核意見／補充說明</th></tr></thead><tbody>'+logRows+'</tbody></table><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\/script></html>');
    win.document.close();
  }

  let certificateArchiveRows=[];
  let standaloneCertificateRows=[];
  function renderCertificateArchive(){
    const q=($('certificateArchiveSearch').value||'').trim().toLowerCase();
    const rows=certificateArchiveRows.filter(x=>[x.file_name,x.document_no,x.applicant_name,x.department,x.subject].some(v=>String(v||'').toLowerCase().includes(q)));
    $('certificateArchiveList').innerHTML='<p class="muted">共 '+rows.length+' 份簽呈附帶證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">'+esc(x.document_no||'未編號')+'｜'+esc(x.applicant_name||'')+'｜'+esc(x.department||'')+'</div><div>'+esc(x.subject||'')+'｜上傳時間：'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載證照</a></div></article>').join('')||'<p class="muted">目前沒有簽呈附帶證照。</p>';
  }
  function renderStandaloneCertificates(){
    const q=($('standaloneCertificateSearch').value||'').trim().toLowerCase();
    const rows=standaloneCertificateRows.filter(x=>[x.file_name,x.uploader_name,x.uploader_employee_no,x.note].some(v=>String(v||'').toLowerCase().includes(q)));
    $('standaloneCertificateList').innerHTML='<p class="muted">共 '+rows.length+' 份獨立歸檔證照</p>'+rows.map(x=>'<article class="request-row" style="display:block;margin-bottom:10px"><b>'+esc(x.file_name)+'</b><div class="muted">上傳人：'+esc(x.uploader_name)+'（'+esc(x.uploader_employee_no)+'）｜'+new Date(x.created_at).toLocaleString('zh-TW')+'</div><div>'+esc(x.note||'無備註')+'</div><div class="row-actions"><a target="_blank" rel="noopener" href="'+x.signed_url+'">開啟／下載</a><button class="danger" type="button" data-delete-certificate="'+x.id+'">刪除</button></div></article>').join('')||'<p class="muted">目前沒有獨立歸檔證照。</p>';
    $('standaloneCertificateList').querySelectorAll('[data-delete-certificate]').forEach(b=>b.addEventListener('click',()=>deleteStandaloneCertificate(b.dataset.deleteCertificate)));
  }
  async function loadCertificateArchive(){
    if(!(profile.role==='admin'||['JIN201001','JIN210823'].includes(profile.employee_no)))return;
    $('certificateArchiveList').innerHTML='<p class="muted">簽呈證照載入中…</p>';
    $('standaloneCertificateList').innerHTML='<p class="muted">獨立證照載入中…</p>';
    const [linked,standalone]=await Promise.all([
      client.from('general_approval_attachments').select('id,request_id,file_name,storage_path,created_at').eq('file_category','certificate').order('created_at',{ascending:false}),
      client.from('certificate_archive').select('*').order('created_at',{ascending:false})
    ]);
    if(linked.error){$('certificateArchiveList').textContent='簽呈證照讀取失敗：'+linked.error.message;return;}
    if(standalone.error){$('standaloneCertificateList').textContent='獨立證照讀取失敗：'+standalone.error.message;return;}
    const ids=[...new Set((linked.data||[]).map(x=>x.request_id))];
    let requests=[];
    if(ids.length){
      const result=await client.from('general_approvals').select('id,document_no,applicant_name,department,subject').in('id',ids);
      if(result.error){$('certificateArchiveList').textContent='簽呈資料讀取失敗：'+result.error.message;return;}
      requests=result.data||[];
    }
    const byId=new Map(requests.map(x=>[x.id,x]));
    certificateArchiveRows=[];
    for(const f of (linked.data||[])){
      const signed=await client.storage.from('general-approval-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)certificateArchiveRows.push({...f,...(byId.get(f.request_id)||{}),signed_url:signed.data.signedUrl});
    }
    standaloneCertificateRows=[];
    for(const f of (standalone.data||[])){
      const signed=await client.storage.from('certificate-archive-files').createSignedUrl(f.storage_path,3600);
      if(!signed.error)standaloneCertificateRows.push({...f,signed_url:signed.data.signedUrl});
    }
    renderCertificateArchive();
    renderStandaloneCertificates();
  }
  async function uploadStandaloneCertificates(event){
    event.preventDefault();
    const files=[...$('standaloneCertificateFiles').files];
    const allowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(!files.length){say('standaloneCertificateMessage','請先選擇證照檔案。');return;}
    if(files.some(f=>!allowed.test(f.name))){say('standaloneCertificateMessage','僅支援 PDF 或圖片格式。');return;}
    if(files.some(f=>f.size>10*1024*1024)){say('standaloneCertificateMessage','單一檔案不可超過 10MB。');return;}
    say('standaloneCertificateMessage','正在上傳…');
    const errors=[];
    for(const file of files){
      const extension=(file.name.match(/\.([a-z0-9]+)$/i)||[])[1]?.toLowerCase()||'bin';
      const path=currentUser.id+'/'+crypto.randomUUID()+'.'+extension;
      const uploaded=await client.storage.from('certificate-archive-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){errors.push(file.name+'：'+uploaded.error.message);continue;}
      const saved=await client.from('certificate_archive').insert({uploader_user_id:currentUser.id,uploader_employee_no:profile.employee_no,uploader_name:profile.full_name,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,note:$('standaloneCertificateNote').value.trim()||null});
      if(saved.error){errors.push(file.name+'：資料登錄失敗 '+saved.error.message);await client.storage.from('certificate-archive-files').remove([path]);}
    }
    $('standaloneCertificateForm').reset();
    say('standaloneCertificateMessage',errors.length?'部分上傳失敗：'+errors.join('；'):'證照已上傳並歸檔。');
    await loadCertificateArchive();
  }
  async function deleteStandaloneCertificate(id){
    if(!confirm('確定刪除此筆獨立證照歸檔？'))return;
    const row=standaloneCertificateRows.find(x=>x.id===id);
    if(!row)return;
    const removed=await client.storage.from('certificate-archive-files').remove([row.storage_path]);
    if(removed.error){alert('檔案刪除失敗：'+removed.error.message);return;}
    const deleted=await client.from('certificate_archive').delete().eq('id',id);
    if(deleted.error){alert('資料刪除失敗：'+deleted.error.message);return;}
    await loadCertificateArchive();
  }

  async function reviewGeneralApproval(id,decision){
    const note=prompt(decision==='approved'?'請填寫簽核意見：':'請填寫退回原因及補充說明：');
    if(note===null)return;
    if(!note.trim()){alert('請填寫簽核意見／退回原因。');return;}
    const {error}=await client.rpc('review_general_approval',{p_request_id:id,p_decision:decision,p_note:note.trim()});
    if(error){alert('簽核處理失敗：'+error.message);return;}
    $('generalApprovalDetailDialog').close();\n    await Promise.all([loadGeneralApprovals(),loadGeneralApprovalInbox()]);alert(decision==='approved'?'已完成本階段簽核。':'已退回上一階段，並保留退回說明。');
  }
  async function resubmitGeneralApproval(id){
    const desc=$('general-resubmit-'+id).value.trim();
    if(!desc){alert('請補充申請內容後再重新送出。');return;}
    const {error}=await client.rpc('resubmit_general_approval',{p_request_id:id,p_description:desc});
    if(error){alert('重新送簽失敗：'+error.message);return;}
    await loadGeneralApprovals();alert('已補充並送往下一簽核階段。');
  }
  function printGeneralApprovalDraft(){
    const win=window.open('','_blank');
    if(!win){alert('瀏覽器封鎖了列印視窗，請允許此網站開啟彈出視窗後再試。');return;}
    const value=id=>$(id).value||'';
    const amount=value('generalApprovalAmount');
    const taxType=value('generalApprovalTaxType');
    const amountText=amount?'
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amountText)+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();+Number(amount).toLocaleString('zh-TW')+'元整（'+taxType+'）':'—';
    const files=[...$('generalApprovalFiles').files].map(f=>f.name);
    const certificates=[...$('generalApprovalCertificates').files].map(f=>f.name);
    win.document.open();
    win.document.write('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>簽核申請預覽</title><style>body{font-family:Arial,"Microsoft JhengHei",sans-serif;color:#222;margin:28px}h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #777;padding:9px;text-align:left;vertical-align:top}th{width:20%;background:#f3f3f3}.content{white-space:pre-wrap;min-height:90px}.muted{color:#555}@media print{body{margin:12mm}}</style><h1>今絢企業股份有限公司<br>一般簽核申請單（送簽前預覽）</h1><table><tr><th>簽呈單號</th><td>'+esc(value('generalApprovalNo'))+'</td><th>申請日期</th><td>'+esc(value('generalApprovalDate'))+'</td></tr><tr><th>申請人</th><td>'+esc(value('generalApprovalApplicant'))+'</td><th>部門</th><td>'+esc(value('generalApprovalDepartment'))+'</td></tr><tr><th>申請類別</th><td>'+esc(value('generalApprovalCategory'))+'</td><th>申請金額</th><td>'+esc(amount?Number(amount).toLocaleString('zh-TW')+' 元':'—')+'</td></tr><tr><th>申請主旨</th><td colspan="3">'+esc(value('generalApprovalSubject'))+'</td></tr><tr><th>詳細內容／申請原因</th><td colspan="3" class="content">'+esc(value('generalApprovalDescription'))+'</td></tr></table><h3>附件清單</h3><ul>'+[...files,...certificates].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul><p class="muted">列印時間：'+new Date().toLocaleString('zh-TW')+'</p><script>window.onload=()=>window.print();<\\/script></html>');
    win.document.close();
  }
  $('printGeneralApprovalDraft').addEventListener('click',printGeneralApprovalDraft);
  $('closeGeneralApprovalDetail').addEventListener('click',()=>$('generalApprovalDetailDialog').close());
  $('generalApprovalDetailPrint').addEventListener('click',()=>printGeneralApproval($('generalApprovalDetailPrint').dataset.id));
  $('generalApprovalDetailApprove').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailApprove').dataset.id,'approved'));
  $('generalApprovalDetailReturn').addEventListener('click',()=>reviewGeneralApproval($('generalApprovalDetailReturn').dataset.id,'returned'));

  $('generalApprovalForm').addEventListener('submit',async e=>{
    e.preventDefault();say('generalApprovalMessage','送出中…');
    const amount=$('generalApprovalAmount').value;
    const selected=[...$('generalApprovalFiles').files];
    const certificates=[...$('generalApprovalCertificates').files];
    const allowed=/\.(pdf|jpe?g|png|webp|docx?|xlsx?|txt)$/i;
    if(selected.some(f=>!allowed.test(f.name))){say('generalApprovalMessage','附件格式不支援，請上傳 PDF、圖片、Word、Excel 或 TXT。');return;}
    if(selected.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一附件不可超過 10MB。');return;}
    const certAllowed=/\.(pdf|jpe?g|png|webp)$/i;
    if(certificates.some(f=>!certAllowed.test(f.name))){say('generalApprovalMessage','證照檔案僅支援 PDF 或圖片格式。');return;}
    if(certificates.some(f=>f.size>10*1024*1024)){say('generalApprovalMessage','單一證照檔案不可超過 10MB。');return;}
    const documentNo=$('generalApprovalNo').value;
    if(!documentNo){say('generalApprovalMessage','請先選擇簽呈單號。');return;}
    const {data:newId,error}=await client.rpc('create_general_approval',{p_category:$('generalApprovalCategory').value,p_subject:$('generalApprovalSubject').value.trim(),p_description:$('generalApprovalDescription').value.trim(),p_amount:amount===''?null:Number(amount),p_document_no:documentNo});
    if(error){say('generalApprovalMessage','送出失敗：'+error.message);return;}
    let uploadErrors=[];
    for(const file of selected){
      const safeName=file.name.replace(/[^\w.\-\u4e00-\u9fff]/g,'_');
      const path=newId+'/'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size});
      if(meta.error)uploadErrors.push(file.name+'：附件資料登錄失敗 '+meta.error.message);
    }
    for(const file of certificates){
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=newId+'/certificate_'+crypto.randomUUID()+'_'+safeName;
      const uploaded=await client.storage.from('general-approval-files').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});
      if(uploaded.error){uploadErrors.push(file.name+'：'+uploaded.error.message);continue;}
      const meta=await client.from('general_approval_attachments').insert({request_id:newId,uploader_user_id:currentUser.id,file_name:file.name,storage_path:path,content_type:file.type||null,file_size:file.size,file_category:'certificate'});
      if(meta.error)uploadErrors.push(file.name+'：證照資料登錄失敗 '+meta.error.message);
    }
    $('generalApprovalForm').reset();
    say('generalApprovalMessage',uploadErrors.length?'申請已送出，但部分附件上傳失敗：'+uploadErrors.join('；'):'申請及附件已送出，進入部門主管簽核。',uploadErrors.length===0);
    await loadGeneralApprovals();
  });
  $('refreshGeneralApprovals').addEventListener('click',loadGeneralApprovals);
  $('refreshCertificateArchive').addEventListener('click',loadCertificateArchive);
  $('certificateArchiveSearch').addEventListener('input',renderCertificateArchive);
  $('standaloneCertificateForm').addEventListener('submit',uploadStandaloneCertificates);
  $('standaloneCertificateSearch').addEventListener('input',renderStandaloneCertificates);
  $('refreshAttendanceArchive').addEventListener('click',loadAttendanceArchive);
  $('attendanceArchiveMonth').addEventListener('change',loadAttendanceArchive);
  $('downloadAttendanceArchive').addEventListener('click',downloadAttendanceArchive);
  $('confirmAttendanceArchive').addEventListener('click',confirmAttendanceArchive);

  async function enterSession() {
    const {data:{user},error}=await client.auth.getUser();
    if(error||!user){showLogin();return;}
    currentUser=user;
    await loadProfile();
    showApp();
    if(profile.role==='admin') {
      client.functions.invoke('manage-employee-status',{body:{sync_inactive_accounts:true}})
        .then(({data,error})=>{if(error||data?.success===false) console.error('停用員工登入封鎖同步未完全成功：',error||data);})
        .catch(err=>console.error('停用員工登入封鎖同步失敗：',err));
    }
    await loadOverview();
  }
  let activeCheckRunning=false;
  async function verifyActiveSession() {
    if(!client||!currentUser||activeCheckRunning)return;
    activeCheckRunning=true;
    try {
      const {data,error}=await client.from('employee_profiles').select('is_active').eq('user_id',currentUser.id).maybeSingle();
      if(!error && (!data || data.is_active!==true)) {
        currentUser=null;profile=null;
        await client.auth.signOut({scope:'local'});
        showLogin();
        say('loginMessage','您的員工帳號已停用，系統已停止目前工作階段；如需查詢歷史資料請洽管理者。');
      }
    } catch(err) {
      console.warn('員工帳號狀態驗證暫時失敗：',err);
    } finally {
      activeCheckRunning=false;
    }
  }
  async function init() {
    if(!client){$('loginMessage').textContent='系統尚未完成設定：請在 config.js 填入 Supabase URL 與 anon/publishable key。';$('loginForm').querySelector('button[type="submit"]').disabled=true;return;}
    client.auth.onAuthStateChange((_event,session)=>{if(!session){currentUser=null;profile=null;showLogin();}});
    try{await enterSession();}catch(e){showLogin();say('loginMessage',e.message);await client.auth.signOut({scope:'local'});}
    window.setInterval(verifyActiveSession,60000);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')verifyActiveSession();});
    window.addEventListener('focus',verifyActiveSession);
  }
  $('toggleLoginPassword').addEventListener('click',()=>{
    const field=$('loginPassword');
    const visible=field.type==='text';
    field.type=visible?'password':'text';
    $('toggleLoginPassword').textContent=visible?'顯示':'隱藏';
    $('toggleLoginPassword').setAttribute('aria-label',visible?'顯示密碼':'隱藏密碼');
  });
  $('loginForm').addEventListener('submit',async e=>{
    e.preventDefault();say('loginMessage','登入中…');
    const employeeNo=$('loginId').value.trim();
    const email=employeeNo.toLowerCase()+'@jinshiuan.local';
    const password=$('loginPassword').value;
    const {error}=await client.auth.signInWithPassword({email,password});
    if(error){say('loginMessage','登入驗證失敗：'+error.message);return;}
    try{await enterSession();}catch(err){say('loginMessage',err.message);await client.auth.signOut();}
  });
  $('logoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mobileLogoutButton').addEventListener('click',()=>client.auth.signOut());
  $('mainNav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page);});
  $('monthlySummaryYear').addEventListener('change',renderMonthlyPersonalSummary);
  $('monthlySummaryMonth').addEventListener('change',renderMonthlyPersonalSummary);
  ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>{
    $(id).addEventListener('input',renderAllLeaveRecords);
    $(id).addEventListener('change',renderAllLeaveRecords);
  });
  $('refreshAllLeaveRecords').addEventListener('click',loadAllLeaveRecords);
  $('exportLeaveRecordsExcel').addEventListener('click',exportLeaveRecordsExcel);
  $('clearLeaveRecordFilters').addEventListener('click',()=>{
    ['leaveRecordFrom','leaveRecordTo','leaveRecordDepartment','leaveRecordStatus','leaveRecordSearch'].forEach(id=>$(id).value='');
    renderAllLeaveRecords();
  });
  document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>goto(b.dataset.goto)));
  $('leaveForm').addEventListener('submit',async e=>{
    e.preventDefault();say('applyMessage','送出中…');
    const payload={user_id:currentUser.id,leave_type:$('leaveType').value,start_date:$('startDate').value,end_date:$('endDate').value,start_time:$('startTime').value,end_time:$('endTime').value,hours:Number($('leaveHours').value),reason:$('leaveReason').value.trim(),delegate_name:$('delegateName').value||null,department:profile.department};
    const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if(!timePattern.test(payload.start_time)||!timePattern.test(payload.end_time)){say('applyMessage','時間請使用 24 小時制 HH:MM 格式，例如 08:30 或 17:30。');return;}
    if(payload.end_date<payload.start_date||(payload.end_date===payload.start_date&&payload.end_time<=payload.start_time)){say('applyMessage','結束日期與時間必須晚於開始日期與時間。');return;}
    if(payload.leave_type==='特休'){
      const {data:balance,error}=await client.rpc('get_my_leave_balance');
      if(error){say('applyMessage','無法確認特休餘額：'+error.message);return;}
      if(Number(balance)<payload.hours){say('applyMessage','特休時數不足，請確認目前餘額。');return;}
    }
    const {data:created,error}=await client.from('leave_requests').insert(payload).select('id').single();
    if(error){say('applyMessage','送出失敗：'+error.message);return;}
    const selectedFiles=Array.from($('leaveAttachments').files||[]);
    let uploadErrors=[];
    for(const file of selectedFiles){
      if(file.size>10485760){uploadErrors.push(file.name+'：超過10MB');continue;}
      const allowed=['application/pdf','image/jpeg','image/png','image/webp'];
      if(!allowed.includes(file.type)){uploadErrors.push(file.name+'：格式不支援');continue;}
      const safeName=file.name.replace(/[^\\w.\\-\\u4e00-\\u9fff]/g,'_');
      const path=currentUser.id+'/'+created.id+'/'+crypto.randomUUID()+'_'+safeName;
      const {error:upErr}=await client.storage.from('leave-request-files').upload(path,file,{contentType:file.type,upsert:false});
      if(upErr){uploadErrors.push(file.name+'：上傳失敗 '+upErr.message);continue;}
      const {error:metaErr}=await client.from('leave_request_attachments').insert({request_id:created.id,uploaded_by:currentUser.id,file_name:file.name,storage_path:path,mime_type:file.type,file_size:file.size});
      if(metaErr){uploadErrors.push(file.name+'：附件資料登錄失敗 '+metaErr.message);}
    }
    $('leaveForm').reset();
    if(uploadErrors.length){say('applyMessage','請假申請已送出，但部分附件未完成：'+uploadErrors.join('；')+'。請至「我的紀錄」確認並聯絡管理者補件。');}
    else say('applyMessage','申請已送出'+(selectedFiles.length?'，附件已一併上傳':'')+'，請等待簽核。',true);
    await loadOverview();
  });
  $('passwordForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('newPassword').value,b=$('confirmPassword').value;
    if(a.length<8||a!==b){say('passwordMessage','請輸入至少 8 碼且兩次相同的新密碼。');return;}
    const {error}=await client.auth.updateUser({password:a});
    if(error){say('passwordMessage','更新失敗：'+error.message);return;}
    const {error:rpcError}=await client.rpc('mark_my_password_changed');
    if(rpcError){say('passwordMessage','密碼已更新，但帳號狀態更新失敗，請聯絡管理者。');return;}
    profile.must_change_password=false;$('passwordDialog').close();
  });
  $('cancelReview').addEventListener('click',()=>$('reviewDialog').close());
  $('rejectReview').addEventListener('click',()=>submitReview('rejected'));
  $('reviewForm').addEventListener('submit',e=>{e.preventDefault();submitReview('approved');});
  init();
})();