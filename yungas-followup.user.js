// ==UserScript==
// @name         Yungas - Follow-up /oi (15 em 15 min)
// @namespace    https://app.yungas.com.br/
// @version      0.5.0
// @description  Follow-up a cada 15 min (máx. 4) a partir da 2ª mensagem do atendente, se o cliente não responder
// @match        https://app.yungas.com.br/*
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    const CONFIG = {
        MY_ASSIGNEE_ID: 169539,
        DRY_RUN: true,                    // true = só loga no console, não envia. false = envia de verdade
        DEBUG: true,                      // mostra no Console por que cada ticket foi ignorado/iniciado
        INTERVALO_MIN: 15,
        MAX_MENSAGENS: 4,
        MARGEM_PRIMEIRO_CONTATO_SEG: 60,  // msg sua até 60s após o 1º contato ainda conta como 1º contato
        IGNORAR_SE_PARADO_HA_MIN: 20,     // não inicia ciclo se a sua última msg é mais antiga que isso
        POLL_INTERVAL_MS: 30000,

        MENSAGENS: [
            'Olá! Ainda estamos aguardando seu retorno para dar continuidade ao atendimento. Podemos ajudar em algo mais?',
            'Olá! Não recebemos sua resposta até o momento. Se precisar de ajuda, é só nos retornar por aqui.',
            'Olá! Seguimos aguardando seu retorno para prosseguir com o chamado.',
            'Olá! Como não tivemos retorno, este chamado será encerrado em breve. Caso precise, é só nos acionar novamente.'
        ],

        SCHEDULE: { ENABLED: true, WEEKDAY_START: 8, WEEKDAY_END: 18, SATURDAY_START: 8, SATURDAY_END: 12 }
    };

    // ===== Aviso de encerramento =====
    const URL_TICKET = (t) => 'https://app.yungas.com.br/helpdesk/#/tickets/detail/' + t.id;
    const tituloOriginal = document.title;
    const DISMISS_KEY = 'yungas_followup_dismissed_v1';

    const loadDismissed = () => { try { return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY)) || []); } catch { return new Set(); } };
    const saveDismissed = (set) => localStorage.setItem(DISMISS_KEY, JSON.stringify(Array.from(set)));

    if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission();
    }

    function bip() {
        try {
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            const o = ctx.createOscillator();
            o.frequency.value = 880;
            o.connect(ctx.destination);
            o.start();
            setTimeout(() => { o.stop(); ctx.close(); }, 300);
        } catch (e) {}
    }

    function avisarEncerrar(t) {
        bip();
        if ('Notification' in window && Notification.permission === 'granted') {
            new Notification('Encerrar ticket', { body: t.ticket_id + ' – ' + CONFIG.MAX_MENSAGENS + ' mensagens sem retorno' });
        }
    }

    function atualizarPainel(lista) {
        const dispensados = loadDismissed();

        // esquece dispensas de tickets que não estão mais na lista
        const idsAtuais = new Set(lista.map(t => String(t.id)));
        let mudou = false;
        for (const id of Array.from(dispensados)) {
            if (!idsAtuais.has(id)) { dispensados.delete(id); mudou = true; }
        }
        if (mudou) saveDismissed(dispensados);

        const visiveis = lista.filter(t => !dispensados.has(String(t.id)));
        let p = document.getElementById('fu-painel');

        if (!visiveis.length) {
            if (p) p.remove();
            document.title = tituloOriginal;
            return;
        }
        if (!p) {
            p = document.createElement('div');
            p.id = 'fu-painel';
            p.style.cssText = 'position:fixed;top:70px;right:20px;z-index:99999;background:#dc2626;color:#fff;' +
                'padding:10px 14px;border-radius:8px;font:13px sans-serif;box-shadow:0 4px 12px rgba(0,0,0,.3);max-width:320px';
            document.body.appendChild(p);
        }
        p.textContent = '';

        const topo = document.createElement('div');
        topo.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:6px';
        const h = document.createElement('div');
        h.style.cssText = 'font-weight:bold';
        h.textContent = '🔴 Encerrar (' + visiveis.length + ')';
        const x = document.createElement('button');
        x.textContent = '✕';
        x.title = 'Fechar aviso';
        x.style.cssText = 'background:transparent;border:0;color:#fff;font-size:16px;cursor:pointer;line-height:1;padding:0 2px';
        x.onclick = () => {
            const d = loadDismissed();
            visiveis.forEach(t => d.add(String(t.id)));
            saveDismissed(d);
            atualizarPainel(lista);
        };
        topo.append(h, x);
        p.appendChild(topo);

        for (const t of visiveis) {
            const url = URL_TICKET(t);
            const el = document.createElement(url ? 'a' : 'div');
            if (url) { el.href = url; el.target = '_blank'; }
            el.style.cssText = 'display:block;color:#fff;padding:2px 0;text-decoration:' + (url ? 'underline' : 'none');
            el.title = t.subject || '';
            el.textContent = '#' + t.ticket_id;
            p.appendChild(el);
        }
        document.title = '🔴 (' + visiveis.length + ') Encerrar – ' + tituloOriginal;
    }

    function criarEtiqueta() {
        const b = document.createElement('div');
        b.style.cssText = 'position:fixed;bottom:12px;left:12px;z-index:99999;padding:4px 10px;border-radius:12px;' +
            'font:11px sans-serif;color:#fff;opacity:.85;background:' + (CONFIG.DRY_RUN ? '#d97706' : '#16a34a');
        b.textContent = CONFIG.DRY_RUN ? 'Follow-up: TESTE (não envia)' : 'Follow-up: ATIVO';
        document.body.appendChild(b);
    }
    // ==================================

    const STATE_KEY = 'yungas_followup_state_v4';
    let currentOperator = null;

    // Última mensagem foi do atendente => estamos aguardando o cliente
    const aguardandoCliente = (t) => t.franchisor_last_replied === true;
    // Muda a cada mensagem nova no ticket
    const marcadorUltimaMsg = (t) => t.last_msg_on || t.last_msg_sended_at || null;

    // Já houve uma mensagem nossa depois do primeiro contato?
    function jaTeveSegundaMsgNossa(t) {
        const primeira = Date.parse(t.first_replied_at);
        const ultima = Date.parse(marcadorUltimaMsg(t));
        if (Number.isNaN(primeira) || Number.isNaN(ultima)) return false;
        return (ultima - primeira) / 1000 > CONFIG.MARGEM_PRIMEIRO_CONTATO_SEG;
    }

    // Log de diagnóstico: só escreve quando o motivo muda, para não poluir o Console
    const ultimoMotivo = new Map();
    function motivo(t, txt) {
        if (!CONFIG.DEBUG) return;
        const id = String(t.id);
        if (ultimoMotivo.get(id) === txt) return;
        ultimoMotivo.set(id, txt);
        console.log('[Follow-up] ' + t.ticket_id + ': ' + txt);
    }

    function dentroDoHorario() {
        if (!CONFIG.SCHEDULE.ENABLED) return true;
        const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
        const d = now.getDay(), h = now.getHours(), S = CONFIG.SCHEDULE;
        if (d === 0) return false;
        if (d === 6) return h >= S.SATURDAY_START && h < S.SATURDAY_END;
        return h >= S.WEEKDAY_START && h < S.WEEKDAY_END;
    }

    async function getOperator() {
        if (currentOperator) return currentOperator;
        try {
            const r = await fetch('/api/v2/users/me', { credentials: 'include' });
            if (r.ok) {
                const d = await r.json();
                if (d && d.id) return (currentOperator = { id: Number(d.id), name: d.name || 'Operador' });
            }
        } catch (e) {}
        return (currentOperator = { id: CONFIG.MY_ASSIGNEE_ID, name: 'Operador Padrão' });
    }

    const loadState = () => { try { return JSON.parse(localStorage.getItem(STATE_KEY)) || {}; } catch { return {}; } };
    const saveState = (s) => localStorage.setItem(STATE_KEY, JSON.stringify(s));

    async function enviar(ticketId, texto) {
        if (CONFIG.DRY_RUN) {
            console.log('[Follow-up] (DRY_RUN) enviaria no #' + ticketId + ':', texto);
            return true;
        }
        const fd = new FormData();
        fd.append('ticketId', String(ticketId));
        fd.append('msgText', '<p>' + texto + '</p>');
        try {
            const r = await fetch('/helpdesk/new-msg', { method: 'POST', body: fd, credentials: 'include' });
            return r.ok;
        } catch (e) { return false; }
    }

    async function scan() {
        if (!dentroDoHorario()) return;
        const op = await getOperator();
        const url = '/api/v2/ticket/list/?status=open&assignees=' + op.id +
            '&mentioned=false&include_fields=markers&ordering=desc_last_message&page=1&usersPage=1';

        let lista = [];
        try {
            const r = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'include' });
            if (!r.ok) return;
            const j = await r.json();
            lista = Array.isArray(j.data) ? j.data : [];
        } catch (e) { return; }

        const state = loadState();
        const abertos = new Set(lista.map(t => String(t.id)));
        const agora = Date.now();
        const paraEncerrar = [];

        // limpa estado de tickets que fecharam / saíram da lista
        for (const id of Object.keys(state)) if (!abertos.has(id)) delete state[id];

        for (const t of lista) {
            const id = String(t.id);
            if (t.solved) continue;
            if (t.first_replied_at === null) { motivo(t, 'ainda sem primeiro contato'); continue; }
            if (Number(t.assignee_id) !== op.id) continue;

            const marc = marcadorUltimaMsg(t);

            // Cliente falou por último: aguardando você. Zera qualquer contagem.
            if (!aguardandoCliente(t)) {
                delete state[id];
                motivo(t, 'cliente falou por último: aguardando você responder');
                continue;
            }

            // Só houve o primeiro contato: ainda não conta
            if (!jaTeveSegundaMsgNossa(t)) {
                delete state[id];
                motivo(t, 'só houve o primeiro contato: ainda não conta');
                continue;
            }

            // A partir daqui: você já mandou a 2ª mensagem (ou mais) e o cliente não respondeu
            let s = state[id];
            if (!s) {
                const idadeMin = (agora - Date.parse(marc)) / 60000;
                if (Number.isNaN(idadeMin) || idadeMin > CONFIG.IGNORAR_SE_PARADO_HA_MIN) {
                    motivo(t, 'sua última mensagem é antiga (' + Math.round(idadeMin) + ' min): ignorado');
                    continue;
                }
                state[id] = s = { startAt: Date.parse(marc), lastSentAt: null, marc, count: 0, done: false, expectMarcChange: false };
                motivo(t, 'ciclo iniciado: primeira mensagem de inatividade em ' + CONFIG.INTERVALO_MIN + ' min');
            } else if (s.marc !== marc) {
                if (s.expectMarcChange) {
                    // foi a nossa própria mensagem automática
                    s.marc = marc;
                    s.expectMarcChange = false;
                } else {
                    // você respondeu de novo à mão: reinicia a contagem a partir da sua mensagem
                    Object.assign(s, { count: 0, startAt: Date.parse(marc), lastSentAt: null, marc, done: false, expectMarcChange: false });
                    motivo(t, 'você enviou nova mensagem: contagem reiniciada');
                }
            }

            if (s.done) { paraEncerrar.push(t); continue; }
            if (window.location.href.includes(id) || (t.ticket_id && window.location.href.includes(t.ticket_id))) {
                motivo(t, 'você está com o ticket aberto: não envia agora');
                continue;
            }

            const referencia = s.lastSentAt || s.startAt;
            if ((agora - referencia) / 60000 < CONFIG.INTERVALO_MIN) continue;

            if (s.count >= CONFIG.MAX_MENSAGENS) {
                s.done = true;
                paraEncerrar.push(t);
                avisarEncerrar(t);
                continue;
            }

            const ok = await enviar(id, CONFIG.MENSAGENS[s.count]);
            if (ok) {
                s.count++;
                s.lastSentAt = Date.now();
                s.expectMarcChange = !CONFIG.DRY_RUN; // nossa msg vai alterar last_msg_on
                console.log('[Follow-up] ✅ ' + t.ticket_id + ' mensagem ' + s.count + '/' + CONFIG.MAX_MENSAGENS);
            }
        }

        atualizarPainel(paraEncerrar);
        saveState(state);
    }

    getOperator().then(op => {
        console.warn('[Follow-up] Ativo para ' + op.name + ' (#' + op.id + ') | DRY_RUN=' + CONFIG.DRY_RUN);
        criarEtiqueta();
        setInterval(scan, CONFIG.POLL_INTERVAL_MS);
        setTimeout(scan, 3000);
    });
})();
