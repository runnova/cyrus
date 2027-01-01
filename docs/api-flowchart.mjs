import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// ---------- palette ----------
const C = {
  client: { fill: '#ffffff', stroke: '#94a3b8', text: '#0f172a' },
  server: { fill: '#171717', stroke: '#171717', text: '#ffffff' },
  dec:    { fill: '#fff7ed', stroke: '#d97706', text: '#7c2d12' },
  err:    { fill: '#fef2f2', stroke: '#dc2626', text: '#991b1b' },
  peer:   { fill: '#eef2ff', stroke: '#4f46e5', text: '#312e81' },
  app:    { fill: '#ecfdf5', stroke: '#059669', text: '#065f46' },
  ok:     { fill: '#dcfce7', stroke: '#16a34a', text: '#14532d' },
  end:    { fill: '#1e293b', stroke: '#1e293b', text: '#ffffff' },
}
const FS = 11.5, LH = 14.5, CW = 6.3
const EDGE = '#64748b', EDGE_ERR = '#dc2626', EDGE_BACK = '#7c3aed'
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const n1 = v => Math.round(v * 10) / 10

// ---------- node / edge helpers ----------
const P = (id, actor, text, extra = {}) => ({ id, shape: 'p', actor, text, ...extra })
const B = (id, actor, text, extra = {}) => ({ id, shape: 'b', actor, text, ...extra })
const D = (id, text, extra = {}) => ({ id, shape: 'd', actor: 'dec', text, ...extra })
const E = (id, text, extra = {}) => ({ id, shape: 'b', actor: 'err', text, lane: 1, ...extra })
const L = (f, t, l = '', extra = {}) => ({ f, t, l, ...extra })

function sizeNode(n) {
  n.lines = n.text.split('\n')
  const tw = Math.max(...n.lines.map(l => l.length)) * CW
  const th = n.lines.length * LH
  if (n.shape === 'd') {
    const b = th / 2, H = b + 18
    const W = (tw / 2 + 8) * (H / (H - b))
    n.w = Math.max(2 * W, 128)
    n.h = 2 * H
  } else if (n.shape === 'p') {
    n.w = Math.max(tw + 44, 96)
    n.h = th + 16
  } else {
    n.w = Math.max(tw + 32, 92)
    n.h = th + 20
  }
}

function cubic(p0, p1, p2, p3, t) {
  const u = 1 - t
  const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0]
  const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]
  return [x, y]
}

function layoutTrack(track) {
  const nodes = track.nodes.map((n, i) => ({ ...n, _i: i }))
  const byId = new Map(nodes.map(n => [n.id, n]))
  const edges = track.edges.map(e => ({ ...e }))
  const forward = edges.filter(e => !e.back)
  const roots = new Set(nodes.map(n => n.id))
  for (const e of forward) roots.delete(e.t)
  const spine = roots.size === 1
  nodes.forEach(n => { sizeNode(n); if (n.lane === undefined) n.lane = (spine && n.actor === 'err' ? 1 : 0) })
  nodes.forEach(n => { n.rank = 0 })
  for (let it = 0; it < nodes.length; it++) {
    for (const e of forward) {
      const a = byId.get(e.f), b = byId.get(e.t)
      b.rank = Math.max(b.rank, a.rank + 1)
    }
  }
  const rowMap = new Map()
  nodes.forEach(n => {
    if (!rowMap.has(n.rank)) rowMap.set(n.rank, [])
    rowMap.get(n.rank).push(n)
  })
  const ranks = [...rowMap.keys()].sort((a, b) => a - b)
  const GAPX = 44, LANEGAP = 76, GAPY = 34

  function laneW(list) { return list.reduce((s, n) => s + n.w, 0) + GAPX * (list.length - 1) }

  function placeRow(row) {
    const byLane = new Map()
    row.forEach(n => {
      if (!byLane.has(n.lane)) byLane.set(n.lane, [])
      byLane.get(n.lane).push(n)
    })
    const lanes = [...byLane.keys()].sort((a, b) => a - b)
    const w0 = byLane.has(0) ? laneW(byLane.get(0)) : 0
    {
      let x = -w0 / 2
      for (const n of (byLane.get(0) || [])) { n.cx = x + n.w / 2; x += n.w + GAPX }
      let cur = w0 / 2 + LANEGAP
      for (const l of lanes.filter(l => l > 0)) {
        let xx = cur
        for (const n of byLane.get(l)) { n.cx = xx + n.w / 2; xx += n.w + GAPX }
        cur += laneW(byLane.get(l)) + LANEGAP
      }
      let curL = -w0 / 2 - LANEGAP
      for (const l of lanes.filter(l => l < 0).sort((a, b) => b - a)) {
        const wl = laneW(byLane.get(l))
        let xx = curL - wl
        for (const n of byLane.get(l)) { n.cx = xx + n.w / 2; xx += n.w + GAPX }
        curL -= wl + LANEGAP
      }
    }
  }

  // order rows by barycenter of predecessors, alternating passes
  for (const pass of [0, 1, 2]) {
    for (const r of ranks) {
      const row = rowMap.get(r)
      if (r === 0 && pass !== 1) continue
      const key = new Map()
      for (const n of row) {
        const preds = forward.filter(e => e.t === n.id).map(e => byId.get(e.f))
        const succs = forward.filter(e => e.f === n.id).map(e => byId.get(e.t))
        let k = n._i * 0.001
        if (pass === 0 || pass === 2) {
          if (preds.length) k = preds.reduce((s, p) => s + (p.cx ?? 0), 0) / preds.length + n.lane * 10000
        } else {
          if (succs.length) k = succs.reduce((s, p) => s + p._i, 0) / succs.length
        }
        key.set(n, k)
      }
      row.sort((a, b) => key.get(a) - key.get(b) || a._i - b._i)
      placeRow(row)
    }
  }
  // final x placement (deterministic)
  for (const r of ranks) placeRow(rowMap.get(r))

  // y placement
  let y = 0
  for (const r of ranks) {
    const row = rowMap.get(r)
    const rh = Math.max(...row.map(n => n.h))
    for (const n of row) n.y = y + (rh - n.h) / 2
    y += rh + GAPY
  }
  for (const n of nodes) { n.x = n.cx - n.w / 2; n.cy = n.y + n.h / 2 }

  // edges
  const parts = []
  const labelParts = []
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  const bb = (x1, y1, x2, y2) => {
    minX = Math.min(minX, x1); maxX = Math.max(maxX, x2)
    minY = Math.min(minY, y1); maxY = Math.max(maxY, y2)
  }
  for (const n of nodes) bb(n.x, n.y, n.x + n.w, n.y + n.h)

  for (const e of edges) {
    const a = byId.get(e.f), b = byId.get(e.t)
    if (!a || !b) throw new Error('bad edge ' + e.f + ' -> ' + e.t)
    const color = e.color || (b.actor === 'err' ? EDGE_ERR : e.back ? EDGE_BACK : EDGE)
    let d, lp
    if (e.back) {
      const sx = a.x, sy = a.cy, dx = b.x, dy = b.cy
      const k = 36 + Math.abs(dy - sy) * 0.10 + 8
      d = `M ${n1(sx)} ${n1(sy)} C ${n1(sx - k)} ${n1(sy)} ${n1(dx - k)} ${n1(dy)} ${n1(dx)} ${n1(dy)}`
      lp = cubic([sx, sy], [sx - k, sy], [dx - k, dy], [dx, dy], 0.5)
      bb(dx - k, Math.min(sy, dy) - 10, dx, Math.max(sy, dy) + 10)
    } else if (a.rank === b.rank) {
      const left = a.cx <= b.cx ? a : b
      const right = a.cx <= b.cx ? b : a
      const sx = left.x + left.w, sy = left.cy, tx = right.x, ty = right.cy
      const mx = (sx + tx) / 2
      d = `M ${n1(sx)} ${n1(sy)} C ${n1(mx)} ${n1(sy)} ${n1(mx)} ${n1(ty)} ${n1(tx)} ${n1(ty)}`
      lp = cubic([sx, sy], [mx, sy], [mx, ty], [tx, ty], 0.5)
    } else {
      const sx = a.cx, sy = a.y + a.h, tx = b.cx, ty = b.y
      let routed = false
      if (b.rank > a.rank + 1) {
        const spanMin = Math.min(sx, tx) - 10, spanMax = Math.max(sx, tx) + 10
        const blockers = nodes.filter(n => n.rank > a.rank && n.rank < b.rank && n.x < spanMax && n.x + n.w > spanMin)
        if (blockers.length) {
          const bx = Math.min(...blockers.map(n => n.x)) - 26
          d = `M ${n1(sx)} ${n1(sy)} C ${n1(sx)} ${n1(sy + 14)} ${n1(bx)} ${n1(sy + 14)} ${n1(bx)} ${n1(sy + 34)} L ${n1(bx)} ${n1(ty - 34)} C ${n1(bx)} ${n1(ty - 14)} ${n1(tx)} ${n1(ty - 14)} ${n1(tx)} ${n1(ty)}`
          lp = [bx, (sy + ty) / 2]
          bb(bx - 12, sy, bx + 6, ty)
          routed = true
        }
      }
      if (!routed) {
        const dy = ty - sy
        const off = Math.max(18, Math.min(60, dy * 0.5))
        d = `M ${n1(sx)} ${n1(sy)} C ${n1(sx)} ${n1(sy + off)} ${n1(tx)} ${n1(ty - off)} ${n1(tx)} ${n1(ty)}`
        lp = cubic([sx, sy], [sx, sy + off], [tx, ty - off], [tx, ty], e.lt ?? 0.5)
      }
    }
    parts.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="1.5" marker-end="url(#arr-${color.slice(1)})"/>`)
    if (e.l) {
      const lw = e.l.length * 5.9 + 10
      const cx = lp[0], cy = lp[1]
      labelParts.push(
        `<rect x="${n1(cx - lw / 2)}" y="${n1(cy - 8)}" width="${n1(lw)}" height="16" rx="4" fill="#ffffff"/>` +
        `<text x="${n1(cx)}" y="${n1(cy + 3.6)}" font-size="10.5" font-weight="600" text-anchor="middle" fill="${color}">${esc(e.l)}</text>`
      )
      bb(cx - lw / 2, cy - 9, cx + lw / 2, cy + 9)
    }
  }

  // nodes drawing
  const nodeParts = []
  for (const n of nodes) {
    const c = C[n.actor] || C.client
    if (n.shape === 'd') {
      const pts = [
        [n.cx, n.y], [n.x + n.w, n.cy], [n.cx, n.y + n.h], [n.x, n.cy]
      ].map(p => `${n1(p[0])},${n1(p[1])}`).join(' ')
      nodeParts.push(`<polygon points="${pts}" fill="${c.fill}" stroke="${c.stroke}" stroke-width="1.6" stroke-linejoin="round"/>`)
    } else {
      const r = n.shape === 'p' ? n.h / 2 : 9
      nodeParts.push(`<rect x="${n1(n.x)}" y="${n1(n.y)}" width="${n1(n.w)}" height="${n1(n.h)}" rx="${n1(r)}" fill="${c.fill}" stroke="${c.stroke}" stroke-width="1.5"/>`)
    }
    const th = n.lines.length * LH
    const ty0 = n.cy - th / 2
    n.lines.forEach((line, i) => {
      nodeParts.push(`<text x="${n1(n.cx)}" y="${n1(ty0 + LH * (i + 0.74))}" font-size="${FS}" font-weight="${n.shape === 'p' ? 600 : 500}" text-anchor="middle" fill="${c.text}">${esc(line)}</text>`)
    })
  }

  const PAD = 8
  let content = `<g transform="translate(${n1(PAD - minX)},${n1(PAD - minY)})">` +
    parts.join('') + nodeParts.join('') + labelParts.join('') + `</g>`
  return { svg: content, w: (maxX - minX) + PAD * 2, h: (maxY - minY) + PAD * 2 }
}

// split a track into independent connected flows, so parallel endpoints read as separate small flows
function splitTrack(track) {
  const adj = new Map(track.nodes.map(n => [n.id, []]))
  for (const e of track.edges) { adj.get(e.f)?.push(e.t); adj.get(e.t)?.push(e.f) }
  const seen = new Set(), comps = []
  for (const n of track.nodes) {
    if (seen.has(n.id)) continue
    const stack = [n.id], idset = new Set([n.id])
    seen.add(n.id)
    while (stack.length) {
      const cur = stack.pop()
      for (const nx of adj.get(cur) || []) if (!seen.has(nx)) { seen.add(nx); idset.add(nx); stack.push(nx) }
    }
    comps.push(idset)
  }
  return comps.map(idset => ({
    nodes: track.nodes.filter(n => idset.has(n.id)),
    edges: track.edges.filter(e => idset.has(e.f)),
  }))
}

// ---------- panels ----------
function T(label, note, nodes, edges) { return { label, note, nodes, edges } }
const panels = []

// ===== 01 every request =====
panels.push({
  title: '01 · every request: gate → auth → token type → scope → handler',
  tracks: [T('', 'all routes in publicRouter() (internal/http/router.go): global gate middleware, then per-route auth + scope', [
    P('s', 'ok', 'any request to the server'),
    D('g1', 'IP banned\nby admin?'),
    E('e1', '403 IP banned'),
    D('g2', 'server\npaused?'),
    E('e2', '503 service paused\nRetry-After: 60'),
    D('g3', 'route has gate\nmiddleware?'),
    D('g4', 'X-Turnstile-Token\nvalid?'),
    E('e3', '403 human verification\nrequired (code: turnstile)'),
    D('h0', 'route needs\nauth?'),
    D('h1', 'Bearer token\nvalid?'),
    E('e4', '401 unauthorized\nor 403 account banned'),
    D('h2', 'app or oauth\ntoken?'),
    D('h3', 'session-only\nroute?', { lane: 1 }),
    E('e5', '403 app tokens\ncannot do that', { lane: 2 }),
    D('h4', 'scope in\nperms?', { lane: 1 }),
    E('e6', '403 app token is missing\nthe <scope> permission', { lane: 2 }),
    D('h5', 'rate limit\nhit?'),
    E('e7', '429 rate limited'),
    B('h6', 'server', 'handler runs\nscope: read · write\nsocial · realtime'),
    B('h7', 'server', 'JSON / 204 / SSE response'),
    P('end', 'end', 'response'),
    B('hPub', 'server', 'handler runs\n(public route)', { lane: 1 }),
    P('pEnd', 'end', 'response', { lane: 2 }),
  ], [
    L('s', 'g1'), L('g1', 'e1', 'yes'), L('g1', 'g2', 'no'),
    L('g2', 'e2', 'yes'), L('g2', 'g3', 'no'),
    L('g3', 'g4', 'yes'), L('g3', 'h0', 'no'),
    L('g4', 'h0', 'yes'), L('g4', 'e3', 'no'),
    L('h0', 'h1', 'yes'), L('h0', 'hPub', 'no'),
    L('hPub', 'pEnd'),
    L('h1', 'h2', 'yes'), L('h1', 'e4', 'no'),
    L('h2', 'h3', 'app / oauth token'), L('h2', 'h5', 'session'),
    L('h3', 'e5', 'yes'), L('h3', 'h4', 'no'),
    L('h4', 'h5', 'yes'), L('h4', 'e6', 'no'),
    L('h5', 'e7', 'yes'), L('h5', 'h6', 'no'),
    L('h6', 'h7'), L('h7', 'end'),
  ])],
})

// ===== 02 accounts & sessions =====
panels.push({
  title: '02a · register (invite only)',
  tracks: [
    T('', 'password goes to the server as typed in JSON over HTTPS; the server hashes it with bcrypt', [
      P('a1', 'ok', 'open sign up'),
      B('a2', 'server', 'GET /gate\n{required, sitekey}'),
      D('a3', 'gate\nrequired?'),
      B('a4', 'client', 'solve Turnstile widget\n→ token'),
      B('a5', 'client', 'POST /register\n{email, username, password,\ninvite, turnstile token}'),
      D('a6', 'turnstile\ntoken ok?'),
      E('ea1', '403 human verification\nrequired (code: turnstile)'),
      D('a7', 'invite code\nvalid & unused?'),
      E('ea2', '400 / 409\n{error: message}'),
      D('a8', 'username + email free,\npassword ok?'),
      B('a9', 'server', 'bcrypt hash password\ninsert user, consume invite'),
      B('a10', 'server', 'create session\n(store token hash, TTL 720 h)'),
      B('a11', 'client', 'save cyrus.session\n{server, token} in localStorage'),
      P('a12', 'end', 'signed in'),
    ], [
      L('a1', 'a2'), L('a2', 'a3'), L('a3', 'a4', 'yes'), L('a3', 'a5', 'no'), L('a4', 'a5'),
      L('a5', 'a6'), L('a6', 'ea1', 'no'), L('a6', 'a7', 'yes'), L('a7', 'ea2', 'no'), L('a7', 'a8', 'yes'),
      L('a8', 'ea2', 'no'), L('a8', 'a9', 'yes'), L('a9', 'a10'), L('a10', 'a11'), L('a11', 'a12'),
    ]),
  ],
})

// ===== 02b login / logout =====
panels.push({
  title: '02b · login, logout & session ending',
  tracks: [
    T('login', '', [
      P('b1', 'ok', 'POST /login\n{username or email, password,\nturnstile token}'),
      D('b2', 'turnstile\ntoken ok?'),
      E('eb1', '403 turnstile'),
      B('b3', 'server', 'find user, bcrypt compare'),
      D('b4', 'password\nmatches?'),
      E('eb2', '401 invalid credentials'),
      B('b5', 'server', 'create session token\n{token, user} TTL 720 h'),
      B('b6', 'client', 'save cyrus.session in localStorage'),
      P('b7', 'end', 'in the app'),
    ], [
      L('b1', 'b2'), L('b2', 'eb1', 'no'), L('b2', 'b3', 'yes'), L('b3', 'b4'),
      L('b4', 'eb2', 'no'), L('b4', 'b5', 'yes'), L('b5', 'b6'), L('b6', 'b7'),
    ]),
    T('logout & session ending', '', [
      P('c1', 'ok', 'POST /logout (session only)'),
      B('c2', 'server', 'delete session row,\nclose that SSE stream'),
      B('c3', 'server', 'SSE \'disconnected\' to peers\nin calls / transfers'),
      B('c4', 'client', 'clear localStorage → login'),
      P('c5', 'end', 'signed out'),
      P('c6', 'ok', 'session expires (720 h)\nor admin kick / ban'),
      B('c7', 'server', 'token stops resolving\n→ 401 unauthorized'),
      B('c8', 'server', 'live SSE closed,\npeers get \'disconnected\''),
      P('c9', 'end', 'logged out'),
    ], [
      L('c1', 'c2'), L('c2', 'c3'), L('c3', 'c4'), L('c4', 'c5'),
      L('c6', 'c7'), L('c7', 'c8'), L('c8', 'c9'),
    ]),
  ],
})

// ===== 03 profile, keys, users, social =====
panels.push({
  title: '03 · profile & keys',
  tracks: [
    T('you', '', [
      P('a1', 'ok', 'GET /me (read)'),
      B('a2', 'server', 'your profile'),
      P('a3', 'end', '200'),
      P('a4', 'ok', 'DELETE /me\n{password} (session only)'),
      D('a5', 'password\nmatches?'),
      E('ea', '401 invalid credentials'),
      B('a6', 'server', 'delete user + sessions,\ndisconnect peers (limit 1 / h)'),
      P('a7', 'end', '204'),
    ], [
      L('a1', 'a2'), L('a2', 'a3'),
      L('a4', 'a5'), L('a5', 'ea', 'no'), L('a5', 'a6', 'yes'), L('a6', 'a7'),
    ]),
    T('keys (stored per user)', '', [
      P('k1', 'ok', 'GET /keys (read)'),
      B('k2', 'server', 'list your key names'),
      P('k3', 'end', '200'),
      P('k4', 'ok', 'PUT /keys/<name>\n{value} (write)'),
      D('k5', 'name + value\naccepted?'),
      E('ke1', '400 bad request'),
      B('k6', 'server', 'store key value'),
      P('k7', 'end', '200'),
      P('k8', 'ok', 'GET /keys/<name> (read)'),
      D('k9', 'key\nexists?'),
      E('ke2', '404 not found'),
      P('k10', 'end', 'value'),
      P('k11', 'ok', 'DELETE /keys/<name> (write)'),
      B('k12', 'server', 'remove key'),
      P('k13', 'end', '204'),
    ], [
      L('k1', 'k2'), L('k2', 'k3'),
      L('k4', 'k5'), L('k5', 'ke1', 'no'), L('k5', 'k6', 'yes'), L('k6', 'k7'),
      L('k8', 'k9'), L('k9', 'ke2', 'no'), L('k9', 'k10', 'yes'),
      L('k11', 'k12'), L('k12', 'k13'),
    ]),
  ],
})

// ===== 04 other users, presence, social graph =====
panels.push({
  title: '04 · other users, presence, social graph',
  tracks: [
    T('other users', '', [
      P('u1', 'ok', 'GET /users/{username}\nGET /users/{username}/keys/<k>\n(read)'),
      D('u2', 'user\nexists?'),
      E('ue1', '404 user not found'),
      B('u3', 'server', 'public profile / key'),
      P('u4', 'end', '200'),
    ], [
      L('u1', 'u2'), L('u2', 'ue1', 'no'), L('u2', 'u3', 'yes'), L('u3', 'u4'),
    ]),
    T('presence', 'SSE connect sets ONLINE, SSE close sets OFFLINE', [
      P('pr1', 'ok', 'POST /presence {status} (write)'),
      B('pr2', 'server', 'store your presence'),
      P('pr3', 'end', '200'),
    ], [L('pr1', 'pr2'), L('pr2', 'pr3')]),
    T('social graph', 'authorize = allow them to connect to you; block = refuse, both directions', [
      P('s1', 'ok', 'POST /authorize/{u} (social)'),
      B('s2', 'server', 'add u to YOUR authorized list\n(now u may connect to you)'),
      P('s3', 'end', '200'),
      P('s4', 'ok', 'DELETE /authorize/{u} (social)'),
      B('s5', 'server', 'remove from authorized list'),
      D('s6', 'live connection\nwith u?'),
      B('s7', 'server', 'cut it, SSE \'disconnected\' to u'),
      P('s8', 'end', '204'),
      P('s9', 'ok', 'POST /block/{u} (social)'),
      B('s10', 'server', 'add u to blocked list'),
      D('s11', 'live connection\nwith u?'),
      B('s12', 'server', 'cut it, SSE \'disconnected\' to u'),
      P('s13', 'end', '204'),
      P('s14', 'ok', 'DELETE /block/{u} (social)'),
      B('s15', 'server', 'remove from blocked list'),
      P('s16', 'end', '204'),
      P('s17', 'ok', 'GET /authorized\nGET /blocked (read)'),
      B('s18', 'server', 'lists of usernames'),
      P('s19', 'end', '200'),
    ], [
      L('s1', 's2'), L('s2', 's3'),
      L('s4', 's5'), L('s5', 's6'), L('s6', 's7', 'yes'), L('s6', 's8', 'no'), L('s7', 's8'),
      L('s9', 's10'), L('s10', 's11'), L('s11', 's12', 'yes'), L('s11', 's13', 'no'), L('s12', 's13'),
      L('s14', 's15'), L('s15', 's16'),
      L('s17', 's18'), L('s18', 's19'),
    ]),
  ],
})

// ===== 04 SSE =====
panels.push({
  title: '05 · realtime hub (GET /events, SSE)',
  tracks: [
    T('stream lifecycle', 'scope realtime · several streams per user allowed · slow clients get dropped (64 frame buffer)', [
      P('e1', 'ok', 'GET /events\nBearer token (realtime)'),
      D('e2', 'over 50\nstreams / min?'),
      E('ee1', '429 rate limited'),
      B('e3', 'server', 'open SSE stream\ntext/event-stream, retry 3000,\nping keepalive'),
      B('e4', 'server', 'hub.subscribe(user)\npresence → ONLINE'),
      B('e5', 'server', 'stream frames: id + event + data\ninvited · accepted · signal ·\ndisconnected · member_invited'),
      D('e6', 'stream still\nopen?'),
      B('e7', 'server', 'hub.unsubscribe\npresence → OFFLINE\ncut live connections,\nSSE \'disconnected\' to peers'),
      P('e8', 'end', 'stream ends\nclient reconnects'),
    ], [
      L('e1', 'e2'), L('e2', 'ee1', 'yes'), L('e2', 'e3', 'no'), L('e3', 'e4'), L('e4', 'e5'),
      L('e5', 'e6'),
      L('e6', 'e5', 'yes (next event)', { back: true }),
      L('e6', 'e7', 'no (client gone)'), L('e7', 'e8'),
    ]),
  ],
})

// ===== 05 1:1 connect =====
panels.push({
  title: '06a · calls (1:1): A starts, B answers',
  tracks: [
    T('A starts: POST /connect/{B}', 'scope realtime · limit 25 / hour', [
      P('a1', 'ok', 'A: POST /connect/{B}\n{kind: call | transfer, video}'),
      D('a2', 'B exists?'),
      E('eA1', '404 user not found'),
      D('a3', 'B is not A?'),
      E('eA2', '400 cannot connect\nto yourself'),
      D('a4', 'B authorized A?'),
      E('eA3', '403 not authorized\n(B: POST /authorize/{A})'),
      D('a5', 'either blocked\nthe other?'),
      E('eA4', '409 user is blocked'),
      D('a6', 'pair already\npending or live?'),
      E('eA5', '409 user is busy'),
      D('a7', 'connect limit\n25 / h hit?'),
      E('eA6', '429 rate limited'),
      B('a8', 'server', 'insert connection (pending)\nid = connection_id'),
      B('a9', 'server', 'SSE \'invited\' → B\n{connection_id, from, kind}\n+ web push if B offline'),
      P('a10', 'end', 'A waits for answer'),
    ], [
      L('a1', 'a2'), L('a2', 'eA1', 'no'), L('a2', 'a3', 'yes'),
      L('a3', 'eA2', 'no'), L('a3', 'a4', 'yes'),
      L('a4', 'eA3', 'no'), L('a4', 'a5', 'yes'),
      L('a5', 'eA4', 'yes'), L('a5', 'a6', 'no'),
      L('a6', 'eA5', 'yes'), L('a6', 'a7', 'no'),
      L('a7', 'eA6', 'yes'), L('a7', 'a8', 'no'),
      L('a8', 'a9'), L('a9', 'a10'),
    ]),
    T('B answers', '', [
      P('b1', 'ok', 'B: SSE \'invited\' arrives'),
      D('b2', 'accept?'),
      B('b3', 'server', 'POST /reject/{id}\nstatus = rejected'),
      P('b4', 'end', 'A gets SSE \'disconnected\''),
      D('b5', 'accept limit\n30 / min?'),
      E('eB1', '429 rate limited'),
      B('b6', 'server', 'POST /accept/{id}\nstatus = active'),
      P('b7', 'end', 'SSE \'accepted\' → both A and B'),
    ], [
      L('b1', 'b2'), L('b2', 'b3', 'no'), L('b3', 'b4'),
      L('b2', 'b5', 'yes'), L('b5', 'eB1', 'yes'), L('b5', 'b6', 'no'), L('b6', 'b7'),
    ]),
  ],
})

// ===== 06b signal relay + transfer =====
panels.push({
  title: '06b · signal relay & file transfer',
  tracks: [
    T('signal relay (both peers)', 'scope realtime · limit 30 / min · SDP, ICE and transfer offers all ride /signal', [
      P('c1', 'ok', 'either peer: POST /signal\n{connection_id, payload}'),
      D('c2', 'member of an\nactive connection?'),
      E('eC1', '404 not found /\n403 forbidden'),
      D('c3', 'signal limit\n30 / min?'),
      E('eC2', '429 rate limited'),
      B('c4', 'server', 'SSE \'signal\' → other peer\n{connection_id, payload}'),
      B('c5', 'peer', 'WebRTC handshake:\noffer → answer → ICE\nP2P, STUN / TURN'),
      D('c6', 'connection\nkind?'),
      B('c7', 'peer', 'call: audio/video RTP\ndirect or via TURN;\nserver never sees media'),
      P('c8', 'end', 'hang up:\nDELETE /connections/{id}'),
      B('c9', 'peer', 'transfer: data channels\n(see track below)', { lane: 1 }),
      P('c10', 'end', 'cancel / done:\nDELETE /connections/{id}', { lane: 1 }),
    ], [
      L('c1', 'c2'), L('c2', 'eC1', 'no'), L('c2', 'c3', 'yes'),
      L('c3', 'eC2', 'yes'), L('c3', 'c4', 'no'),
      L('c4', 'c5'), L('c5', 'c6'),
      L('c6', 'c7', 'call'), L('c7', 'c8'),
      L('c6', 'c9', 'transfer'), L('c9', 'c10'),
    ]),
    T('transfer over data channels', 'built on the same /signal relay: up to 6 PeerLinks, 256 KB blocks, acks every 256 KB / 100 ms', [
      P('t1', 'ok', 'A sends offer\n{name, size} inside /signal'),
      D('t2', 'B accepts\nthe file?'),
      P('t3', 'end', 'B declines → A cancels\n(DELETE /connections/{id})'),
      B('t4', 'peer', 'A opens up to 6 PeerLinks,\neach negotiated with extra\n/signal {link: n} payloads'),
      B('t5', 'peer', 'A reads 256 KB chunks,\nsends over WebRTC data channels,\nbalanced across links (2 MB buffer)'),
      B('t6', 'peer', 'B reorders by offset,\nacks every 256 KB / 100 ms,\nresync after 2.5 s gap'),
      B('t7', 'peer', 'B saves to /pending/<name>\nor showSaveFilePicker'),
      P('t8', 'end', 'done · either side can cancel\n→ DELETE connection → \'disconnected\''),
    ], [
      L('t1', 't2'), L('t2', 't3', 'no'), L('t2', 't4', 'yes'),
      L('t4', 't5'), L('t5', 't6'), L('t6', 't7'), L('t7', 't8'),
    ]),
  ],
})

// ===== 06c end connection & list =====
panels.push({
  title: '06c · end connection & list',
  tracks: [
    T('', '', [
      P('d1', 'ok', 'DELETE /connections/{id}\n(or block / unauthorize / logout)'),
      B('d2', 'server', 'delete row, SSE \'disconnected\'\nto the other peer'),
      P('d3', 'end', 'torn down'),
      P('d4', 'ok', 'GET /connections (realtime)'),
      B('d5', 'server', 'your pending + active\nconnections'),
      P('d6', 'end', '200'),
    ], [
      L('d1', 'd2'), L('d2', 'd3'),
      L('d4', 'd5'), L('d5', 'd6'),
    ]),
  ],
})

// ===== 06 conferences =====
panels.push({
  title: '07a · conferences (group calls): A starts, B answers',
  tracks: [
    T('A starts: POST /conferences {username, video}', 'scope realtime · limit 25 / hour', [
      P('a1', 'ok', 'A: POST /conferences\n{username: B, video}'),
      D('a2', 'A already in\na call?'),
      E('eA1', '409 you are\nalready in a call'),
      D('a3', 'conference limit\n25 / h hit?'),
      E('eA2', '429 rate limited'),
      D('a4', 'B authorized A?'),
      E('eA3', '403 not authorized'),
      D('a5', 'either blocked?'),
      E('eA4', '409 user is blocked'),
      D('a6', 'B busy?'),
      E('eA5', '409 user is busy'),
      B('a7', 'server', 'create conference (ringing)\nadd A as member'),
      B('a8', 'server', 'SSE \'invited\' → B\n{connection_id, from}\n+ web push if B offline'),
      P('a9', 'end', 'A waits (no decline endpoint)'),
    ], [
      L('a1', 'a2'), L('a2', 'eA1', 'yes'), L('a2', 'a3', 'no'),
      L('a3', 'eA2', 'yes'), L('a3', 'a4', 'no'),
      L('a4', 'eA3', 'no'), L('a4', 'a5', 'yes'),
      L('a5', 'eA4', 'yes'), L('a5', 'a6', 'no'),
      L('a6', 'eA5', 'yes'), L('a6', 'a7', 'no'),
      L('a7', 'a8'), L('a8', 'a9'),
    ]),
    T('B answers', '', [
      P('b1', 'ok', 'B: POST /conferences/{id}/accept'),
      D('b2', 'status is\nringing?'),
      E('eB1', '409 conference\nis not ringing'),
      B('b3', 'server', 'add B, status = active\nSSE \'accepted\' to members'),
      P('b4', 'end', 'conference live'),
    ], [
      L('b1', 'b2'), L('b2', 'eB1', 'no'), L('b2', 'b3', 'yes'), L('b3', 'b4'),
    ]),
  ],
})

// ===== 07b inside the conference =====
panels.push({
  title: '07b · conferences: inside the room',
  tracks: [
    T('signal relay (mesh)', 'every pair of members negotiates its own WebRTC connection', [
      P('b5', 'ok', 'member: POST /conferences/{id}/signal\n{to, payload}'),
      B('b6', 'server', 'SSE \'signal\' → \'to\' member\n{connection_id, from, payload}'),
      B('b7', 'peer', 'WebRTC mesh:\nevery pair connects P2P'),
      P('b8', 'end', 'media flows'),
    ], [L('b5', 'b6'), L('b6', 'b7'), L('b7', 'b8')]),
    T('invite, leave, list', '', [
      P('b9', 'ok', 'member: POST /conferences/{id}/invite\n{username}'),
      D('b10', 'invite check ok?\nauthorized, not blocked,\ntarget not busy'),
      E('eB2', '403 / 409'),
      B('b11', 'server', 'SSE \'invited\' → target\nSSE \'member_invited\' → others'),
      P('b12', 'end', 'target joins via /accept'),
      P('b13', 'ok', 'member: DELETE /conferences/{id}'),
      B('b14', 'server', 'remove member,\nSSE \'disconnected\' to others\n(empty conference dropped)'),
      P('b15', 'end', '204'),
      P('b16', 'ok', 'GET /conferences\nGET /conferences/candidates'),
      B('b17', 'server', 'your live conferences;\nusers you may invite'),
      P('b18', 'end', '200'),
    ], [
      L('b9', 'b10'), L('b10', 'eB2', 'no'), L('b10', 'b11', 'yes'), L('b11', 'b12'),
      L('b13', 'b14'), L('b14', 'b15'),
      L('b16', 'b17'), L('b17', 'b18'),
    ]),
  ],
})

// ===== 07 push =====
panels.push({
  title: '08 · web push notifications',
  tracks: [
    T('subscribe / unsubscribe', '', [
      P('p1', 'ok', 'GET /push/key (realtime)'),
      B('p2', 'server', 'VAPID public key'),
      B('p3', 'client', 'ask Notification permission,\npushManager.subscribe'),
      D('p4', 'permission\ngranted?'),
      P('p5', 'end', 'no push, SSE only'),
      B('p6', 'client', 'POST /push/subscribe\n{endpoint, p256dh, auth}'),
      D('p7', 'endpoint + keys\nvalid?'),
      E('eP1', '400 invalid endpoint /\nsubscription key / auth'),
      B('p8', 'server', 'upsert subscription\n(limit 60 / min)'),
      P('p9', 'end', '201 {ok: true}'),
      P('p10', 'ok', 'POST /push/unsubscribe\n{endpoint}'),
      B('p11', 'server', 'delete that subscription\n(60 / min)'),
      P('p12', 'end', '200'),
    ], [
      L('p1', 'p2'), L('p2', 'p3'), L('p3', 'p4'), L('p4', 'p5', 'no'), L('p4', 'p6', 'yes'),
      L('p6', 'p7'), L('p7', 'eP1', 'no'), L('p7', 'p8', 'yes'), L('p8', 'p9'),
      L('p10', 'p11'), L('p11', 'p12'),
    ]),
    T('delivery', 'used for invites when the target has no open SSE stream', [
      B('d1', 'server', 'event for a user with\nno open SSE stream'),
      B('d2', 'server', 'pushToUser: web push to every\nstored subscription'),
      B('d3', 'client', 'service worker shows\nnotification, click opens app'),
      P('d4', 'end', 'user comes online (SSE)'),
    ], [L('d1', 'd2'), L('d2', 'd3'), L('d3', 'd4')]),
  ],
})

// ===== 08 apps & oauth =====
panels.push({
  title: '09 · apps: personal API tokens & oauth developer apps',
  tracks: [
    T('personal API tokens', 'session-only routes: app tokens cannot call them', [
      P('a1', 'ok', 'POST /apps\n{name, perms} (session only)'),
      D('a2', 'name 1-60 chars,\nknown perms?'),
      E('eA1', '400 bad request'),
      D('a3', 'under 50\napp tokens?'),
      E('eA2', '409 too many app tokens'),
      B('a4', 'server', 'generate prefixed token\n(only its hash is stored)'),
      B('a5', 'client', 'shown once; use as\nAuthorization: Bearer <token>'),
      P('a6', 'end', 'scoped calls (see 01)'),
      P('a7', 'ok', 'GET /apps\nPATCH /apps/{id}\nDELETE /apps/{id}'),
      B('a8', 'server', 'list / rename + perms / revoke'),
      P('a9', 'end', '200 / 204'),
    ], [
      L('a1', 'a2'), L('a2', 'eA1', 'no'), L('a2', 'a3', 'yes'),
      L('a3', 'eA2', 'no'), L('a3', 'a4', 'yes'), L('a4', 'a5'), L('a5', 'a6'),
      L('a7', 'a8'), L('a8', 'a9'),
    ]),
    T('oauth app owner: /dev/apps', 'max 3 oauth apps per user (MAX_APPS_PER_USER)', [
      P('o1', 'ok', 'POST /dev/apps\n{name, icon_url, redirect_uris,\nallow_localhost} (session only)'),
      D('o2', 'redirect uris all https://\nor http://localhost?'),
      E('eO1', '400 redirect uris must be\nhttps:// or http://localhost'),
      D('o3', 'under 3\napps?'),
      E('eO2', '409 too many apps'),
      B('o4', 'server', 'create oauth app\napp_id = client id'),
      P('o5', 'end', '201'),
      P('o6', 'ok', 'GET /dev/apps\nPATCH /dev/apps/{id}\nDELETE /dev/apps/{id}'),
      B('o7', 'server', 'edit metadata / redirects,\ndelete app'),
      P('o8', 'end', '200 / 204'),
      P('o9', 'ok', 'GET /dev/apps/{id}/users\nPOST /dev/apps/{id}/bans\nDELETE .../bans/{username}'),
      B('o10', 'server', 'connected users, ban / unban\na user from the app'),
      P('o11', 'end', '200 / 204'),
    ], [
      L('o1', 'o2'), L('o2', 'eO1', 'no'), L('o2', 'o3', 'yes'),
      L('o3', 'eO2', 'no'), L('o3', 'o4', 'yes'), L('o4', 'o5'),
      L('o6', 'o7'), L('o7', 'o8'),
      L('o9', 'o10'), L('o10', 'o11'),
    ]),
  ],
})

// ===== 10 oauth sign in (PKCE) =====
panels.push({
  title: '10 · oauth sign in: PKCE authorization code',
  tracks: [
    T('', 'code lives 10 min, one use; oauth token TTL 720 h (OAUTH_TOKEN_TTL)', [
      P('r1', 'ok', 'app: open client consent page\napp_id, redirect_uri, perms,\nstate, code_challenge'),
      P('r2', 'ok', 'client: POST /oauth/request\n{same fields} (gate middleware)'),
      D('r3', 'app_id exists &\nredirect uri allowed?'),
      E('eR1', '404 app not found /\n400 redirect_uri is not allowed'),
      D('r4', 'perms valid\n& at least one?'),
      E('eR2', '400 unknown permission /\napprove at least one permission'),
      B('r5', 'server', 'return app name, icon, owner,\nperms + permission descriptions'),
      B('r6', 'client', 'consent screen'),
      D('r7', 'user approves?'),
      B('r8', 'client', 'send user to\nredirect_uri?error=access_denied'),
      P('r8e', 'end', 'no token'),
      P('r9', 'ok', 'client: POST /oauth/authorize\n(session + same fields)'),
      D('r10', 'banned from\nthis app?'),
      E('eR3', '403 you are banned\nfrom this app'),
      D('r11', 'challenge is\nbase64url S256?'),
      E('eR4', '400 code_challenge is missing /\nmust be a base64url S256 challenge'),
      B('r12', 'server', 'store one-time code (10 min)\nhash bound to app, user,\nredirect, perms, challenge'),
      B('r13', 'server', 'respond {code, expires_at,\nredirect_url with code + state}'),
      B('r14', 'client', 'redirect user to\nredirect_uri?code=...&state=...'),
      P('r15', 'ok', 'app: POST /oauth/token\n{app_id, code, redirect_uri,\ncode_verifier}'),
      D('r16', 'code unused,\nunexpired, app ok?'),
      E('eR5', '400 invalid or expired code'),
      D('r17', 'redirect matches,\nPKCE verifies?'),
      E('eR6', '400 redirect_uri does not match /\ncode_verifier is wrong'),
      D('r18', 'user banned\nfrom app?'),
      E('eR7', '403 you are banned\nfrom this app'),
      B('r19', 'server', 'mint app token (TTL 720 h)\nperms chosen at consent'),
      B('r20', 'client', 'Bearer token → calls API\n(scope check in panel 01)'),
      P('r21', 'end', 'token + expiry'),
      P('r22', 'ok', 'user: GET /oauth/apps\nDELETE /oauth/apps/{app_id}'),
      B('r23', 'server', 'list grants / revoke app token\n(owner ban also cuts access)'),
      P('r24', 'end', '200 / 204'),
    ], [
      L('r1', 'r2'), L('r2', 'r3'), L('r3', 'eR1', 'no'), L('r3', 'r4', 'yes'),
      L('r4', 'eR2', 'no'), L('r4', 'r5', 'yes'), L('r5', 'r6'), L('r6', 'r7'),
      L('r7', 'r8', 'no'), L('r8', 'r8e'), L('r7', 'r9', 'yes'),
      L('r9', 'r10'), L('r10', 'eR3', 'yes'), L('r10', 'r11', 'no'),
      L('r11', 'eR4', 'no'), L('r11', 'r12', 'yes'),
      L('r12', 'r13'), L('r13', 'r14'), L('r14', 'r15'),
      L('r15', 'r16'), L('r16', 'eR5', 'no'), L('r16', 'r17', 'yes'),
      L('r17', 'eR6', 'no'), L('r17', 'r18', 'yes'),
      L('r18', 'eR7', 'yes'), L('r18', 'r19', 'no'),
      L('r19', 'r20'), L('r20', 'r21'),
      L('r22', 'r23'), L('r23', 'r24'),
    ]),
  ],
})

// ===== 09 admin =====
panels.push({
  title: '11 · admin API (separate port, ADMIN_ADDR default 127.0.0.1:9090)',
  tracks: [
    T('guard on /api/*', 'dashboard GET / is plain admin.html; all /api/* goes through this guard', [
      P('ad1', 'ok', 'admin: <admin host>/api/...\nBearer <admin token>'),
      D('ad2', 'over 300 / min\nper IP?'),
      E('eAd1', '429 rate limited'),
      D('ad3', 'token\nmatches?'),
      E('eAd2', '401 unauthorized'),
      P('ad4', 'end', 'handler runs'),
    ], [
      L('ad1', 'ad2'), L('ad2', 'eAd1', 'yes'), L('ad2', 'ad3', 'no'),
      L('ad3', 'eAd2', 'no'), L('ad3', 'ad4', 'yes'),
    ]),
    T('read', '', [
      P('rb1', 'ok', 'admin read calls'),
      B('rb2', 'server', 'GET /api/stats\nGET /api/system\nGET /api/sessions\nGET /api/users\nGET /api/ips\nGET /api/invites'),
      P('rb3', 'end', 'JSON: totals, sessions, users,\nIP bans, invites, system info'),
    ], [L('rb1', 'rb2'), L('rb2', 'rb3')]),
    T('act on users & sessions', '', [
      P('uc1', 'ok', 'admin user / session actions'),
      B('uc2', 'server', 'POST /api/users/kick\nPOST /api/users/password\nPOST /api/users/ban\nPOST /api/users/unban\nPOST /api/sessions/end\nPOST /api/sessions/purge'),
      P('uc3', 'end', 'applied; kicked sessions\nlose their token (401)'),
    ], [L('uc1', 'uc2'), L('uc2', 'uc3')]),
    T('limits, IPs, invites, pause', '', [
      P('lc1', 'ok', 'admin limit / system actions'),
      B('lc2', 'server', 'POST /api/ratelimits/reset\nPOST /api/ips/ban\nPOST /api/ips/unban\nPOST /api/invites\nPOST /api/invites/revoke\nPOST /api/pause\nPOST /api/resume'),
      P('lc3', 'end', 'applied; pause = 503 on the\npublic API (branch in 01)'),
    ], [L('lc1', 'lc2'), L('lc2', 'lc3')]),
  ],
})

// ---------- render ----------
for (const p of panels) {
  p.blocks = p.tracks.map(t => splitTrack(t).map(c => layoutTrack(c)))
  let contentW = 0
  p.tracks.forEach((t, i) => { for (const b of p.blocks[i]) contentW = Math.max(contentW, b.w) })
  contentW = Math.max(contentW, p.title.length * 9.3)
  p.tracks.forEach(t => {
    if (t.label) contentW = Math.max(contentW, t.label.length * 7.0)
    if (t.note) contentW = Math.max(contentW, t.note.length * 5.8)
  })
  p.naturalW = contentW + 48
  let h = 46
  p.tracks.forEach((t, i) => {
    if (t.label) h += 22
    if (t.note) h += 16
    const bs = p.blocks[i]
    h += bs.reduce((s, b) => s + b.h, 0) + 16 * (bs.length - 1) + 14
  })
  h += 8
  p.h = h
}

// column packing: keep panel order, split the sequence into k columns
// (linear partition minimising the tallest column), pick k by w + h.
const COLGAP = 46, MARGIN = 40
const PGAP = 30
function packColumns(k) {
  const n = panels.length, INF = 1e9
  const dp = Array.from({ length: n + 1 }, () => new Array(k + 1).fill(INF))
  const sp = Array.from({ length: n + 1 }, () => new Array(k + 1).fill(0))
  dp[0][0] = 0
  for (let j = 1; j <= k; j++) for (let i = 1; i <= n; i++) for (let m = j - 1; m < i; m++) {
    let h = 0
    for (let t = m; t < i; t++) h += panels[t].h + PGAP
    const v = Math.max(dp[m][j - 1], h)
    if (v < dp[i][j]) { dp[i][j] = v; sp[i][j] = m }
  }
  const cols = []
  for (let i = n, j = k; j > 0; j--) { const m = sp[i][j]; cols.unshift(panels.slice(m, i)); i = m }
  const w = MARGIN * 2 + cols.reduce((s, col) => s + Math.max(...col.map(p => p.naturalW)), 0) + COLGAP * (cols.length - 1)
  const h = 128 + dp[n][k] + 30
  return { cols, w, h }
}
let best = null
for (let k = 1; k <= Math.min(8, panels.length); k++) {
  const r = packColumns(k)
  if (!best || r.w + r.h < best.w + best.h) best = { ...r, k }
}
const columns = best.cols
const colW = columns.map(col => Math.max(...col.map(p => p.naturalW)))
const totalW = best.w
const totalH = best.h

const svg = []
svg.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(totalW)}" height="${Math.round(totalH)}" viewBox="0 0 ${Math.round(totalW)} ${Math.round(totalH)}" font-family="Inter, 'Segoe UI', system-ui, -apple-system, sans-serif">`)
svg.push(`<rect width="100%" height="100%" fill="#f8fafc"/>`)

// markers for every edge color
const colorsUsed = new Set([EDGE, EDGE_ERR, EDGE_BACK])
svg.push('<defs>')
for (const c of colorsUsed) {
  svg.push(`<marker id="arr-${c.slice(1)}" viewBox="0 0 10 10" refX="8.4" refY="5" markerUnits="userSpaceOnUse" markerWidth="8.5" markerHeight="8.5" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill="${c}"/></marker>`)
}
svg.push('</defs>')

// header
svg.push(`<text x="${MARGIN}" y="46" font-size="24" font-weight="800" fill="#0f172a">cyrus API · full flowchart</text>`)
svg.push(`<text x="${MARGIN}" y="68" font-size="12" fill="#475569">every route, decision and branch, checked against runnova/cyrus-server on 2026-12-31 · pill = start / end · box = step · diamond = decision · red box = error path</text>`)
svg.push(`<text x="${MARGIN}" y="84" font-size="12" fill="#475569">colors: dark = server · white = client / browser · indigo = peer to peer (WebRTC) · green = app / success · amber diamond = decision · purple dashed arrow = loop</text>`)

// legend swatches row
const legend = [
  ['pill', 'ok', 'start'], ['pill', 'end', 'end'], ['d', 'dec', 'decision'], ['b', 'dec', 'no / yes branch'],
  ['b', 'server', 'server'], ['b', 'client', 'client / browser'], ['b', 'peer', 'peer (WebRTC)'], ['b', 'app', 'app / oauth client'], ['b', 'err', 'error path'],
]
let lx = MARGIN
const ly = 100
for (const [shape, actor, label] of legend) {
  const c = C[actor]
  if (shape === 'pill') svg.push(`<rect x="${lx}" y="${ly}" width="26" height="15" rx="7.5" fill="${c.fill}" stroke="${c.stroke}" stroke-width="1.4"/>`)
  else if (shape === 'd') svg.push(`<polygon points="${lx + 13},${ly} ${lx + 26},${ly + 7.5} ${lx + 13},${ly + 15} ${lx},${ly + 7.5}" fill="${c.fill}" stroke="${c.stroke}" stroke-width="1.4"/>`)
  else svg.push(`<rect x="${lx}" y="${ly}" width="26" height="15" rx="3" fill="${c.fill}" stroke="${c.stroke}" stroke-width="1.4"/>`)
  svg.push(`<text x="${lx + 31}" y="${ly + 11.3}" font-size="10.5" fill="#475569">${esc(label)}</text>`)
  lx += 31 + label.length * 5.9 + 18
}

// panels in columns
columns.forEach((col, ci) => {
  const colX = MARGIN + colW.slice(0, ci).reduce((s, w) => s + w, 0) + COLGAP * ci
  let y = 130
  const W = colW[ci]
  for (const p of col) {
    svg.push(`<rect x="${n1(colX)}" y="${n1(y)}" width="${n1(W)}" height="${n1(p.h)}" rx="14" fill="#ffffff" stroke="#e2e8f0" stroke-width="1.5"/>`)
    svg.push(`<text x="${n1(colX + 24)}" y="${n1(y + 30)}" font-size="15" font-weight="700" fill="#0f172a">${esc(p.title)}</text>`)
    let ty = y + 46
    p.tracks.forEach((t, i) => {
      const bs = p.blocks[i]
      if (t.label) {
        svg.push(`<text x="${n1(colX + 24)}" y="${n1(ty + 14)}" font-size="11" font-weight="700" letter-spacing="0.6" fill="#334155">${esc(t.label.toUpperCase())}</text>`)
        ty += 22
      }
      if (t.note) {
        svg.push(`<text x="${n1(colX + 24)}" y="${n1(ty + 11)}" font-size="10.5" fill="#64748b">${esc(t.note)}</text>`)
        ty += 16
      }
      bs.forEach((b, bi) => {
        svg.push(`<g transform="translate(${n1(colX + (W - b.w) / 2)},${n1(ty)})">${b.svg}</g>`)
        ty += b.h + (bi < bs.length - 1 ? 16 : 0)
      })
      ty += 14
    })
    y += p.h + 30
  }
})

svg.push('</svg>')
const out = svg.join('\n')
const outPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'api-flowchart.svg')
fs.writeFileSync(outPath, out)
console.log('wrote', outPath, out.length, 'bytes', Math.round(totalW) + 'x' + Math.round(totalH), 'columns', columns.map(c => c.length).join('+'))
