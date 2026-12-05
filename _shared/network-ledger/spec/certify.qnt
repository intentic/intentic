// -*- mode: Bluespec; -*-
// intentic-ledger/1 (README.md): certification by witness quorums, owners who equivocate, what an epoch's close applies
// and holds, and the witness set changing at every epoch. The close's AGREEMENT (one close value per epoch) is close.qnt;
// here a close is one atomic step that may pick ANY set of reveals worth a quorum, so every invariant holds whichever
// close the agreement decides.
//
// Checked: P1a (no two conflicting certified entries, within an epoch and across the lodging window), P4 (the applied
// entries of each account form one chain), P3 (no negative balance, every debit covered, supply = issued - decayed -
// destroyed), that every certified entry is applied or held pending by the next close, and that no entry a faulty
// witness forged for a log account is ever applied or held.
module certify {
  type Witness = str
  type Account = str
  // A ledger entry: an account's chain position, by id in the fixed tree below. Id 0 is "no entry yet".
  type Entry = { acct: Account, id: int }
  type Vote = { w: Witness, e: int, x: Entry }
  type Cert = { e: int, x: Entry }
  type Lodged = { w: Witness, e: int, x: Entry }
  type Freeze = { w: Witness, e: int, a: Account }
  // What a close agrees, per account: free balance, held balance, the last applied entry, the entries pending as the
  // leaf lists them (at most PENDING_KEPT), whether two or more were (blocked), and, as a ghost the leaf does not hold,
  // every entry held (what `held` covers and a late certificate may resolve).
  type Closed = {
    bal: Account -> int,
    held: Account -> int,
    head: Account -> int,
    pending: Account -> Set[int],
    blocked: Account -> bool,
    holding: Account -> Set[int],
    issued: int,
    decayed: int,
    destroyed: int,
  }

  pure val ACCOUNTS: Set[Account] = Set("a", "b")
  pure val WITNESSES: Set[Witness] = Set("w1", "w2", "w3", "w4", "w5")
  // w4 is Byzantine in every epoch: it votes for anything, hides votes and claims certificates as it likes.
  pure val FAULTY: Set[Witness] = Set("w4")
  // "b" is a log account (inp://<address>): its entries are records in its own log, which a faulty witness can forge (a
  // tree and a checkpoint of its own making under b's origin). "a" is a personhood account, whose entries its key chain
  // signs, so no witness can forge one.
  pure val LOG_ACCOUNTS: Set[Account] = Set("b")
  pure val LAST_EPOCH = 3
  // How many pending entries an account leaf lists (the code keeps 8): one here, so an equivocation always holds more
  // entries than it lists.
  pure val PENDING_KEPT = 1

  // Every entry an owner can sign, as one tree per account (the parent of each id, its height, amount and kind).
  // Siblings (same parent) are what an owner who equivocates signs: 1/2, 3/4.
  pure val IDS: Set[int] = 1.to(6)
  pure val PARENT: int -> int = Map(0 -> 0, 1 -> 0, 2 -> 0, 3 -> 1, 4 -> 1, 5 -> 2, 6 -> 3)
  pure val HEIGHT: int -> int = Map(0 -> 0, 1 -> 1, 2 -> 1, 3 -> 2, 4 -> 2, 5 -> 2, 6 -> 3)
  pure val AMOUNT: int -> int = Map(0 -> 0, 1 -> 2, 2 -> 1, 3 -> 1, 4 -> 2, 5 -> 1, 6 -> 1)
  // A burn destroys its amount; anything else is a transfer to the other account.
  pure val BURN: int -> bool = Map(0 -> false, 1 -> false, 2 -> false, 3 -> false, 4 -> true, 5 -> false, 6 -> true)
  pure def other(a: Account): Account = if (a == "a") "b" else "a"
  pure val ENTRIES: Set[Entry] = tuples(ACCOUNTS, IDS).map(((a, i)) => { acct: a, id: i })

  // The witness set changes every epoch (reconfiguration). Weights total 7; the faulty weight, 2, is below a third.
  pure def weight(e: int, w: Witness): int =
    if (e % 3 == 0) Map("w1" -> 2, "w2" -> 2, "w3" -> 1, "w4" -> 2, "w5" -> 0).get(w)
    else if (e % 3 == 1) Map("w1" -> 0, "w2" -> 2, "w3" -> 2, "w4" -> 2, "w5" -> 1).get(w)
    else Map("w1" -> 1, "w2" -> 0, "w3" -> 2, "w4" -> 2, "w5" -> 2).get(w)
  pure def members(e: int): Set[Witness] = WITNESSES.filter(w => weight(e, w) > 0)
  pure def weightOf(e: int, ws: Set[Witness]): int = ws.fold(0, (s, w) => s + weight(e, w))
  pure def total(e: int): int = weightOf(e, members(e))
  // More than two thirds: floor(2W/3) + 1.
  pure def quorum(e: int): int = (2 * total(e)) / 3 + 1

  pure def up(i: int): int = PARENT.get(i)
  pure def ancestorOrSelf(p: int, i: int): bool = p == i or p == up(i) or p == up(up(i)) or p == up(up(up(i)))
  // Two entries of one account conflict when neither is on the other's chain.
  pure def conflicting(x: Entry, y: Entry): bool =
    x.acct == y.acct and not(ancestorOrSelf(x.id, y.id)) and not(ancestorOrSelf(y.id, x.id))
  // The ids on the chain above `s` up to and including `h` (s an ancestor of h).
  pure def pathAbove(s: int, h: int): Set[int] = Set(h, up(h), up(up(h))).filter(i => i != 0 and i != s and ancestorOrSelf(s, i))
  pure def sumAmounts(ids: Set[int]): int = ids.fold(0, (t, i) => t + AMOUNT.get(i))
  pure def maxAmount(ids: Set[int]): int = ids.fold(0, (m, i) => if (AMOUNT.get(i) > m) AMOUNT.get(i) else m)
  pure def pick(ids: Set[int], fallback: int): int = ids.fold(fallback, (_, i) => i)
  // The smallest PENDING_KEPT ids: what the leaf lists.
  pure def kept(ids: Set[int]): Set[int] = ids.filter(i => ids.filter(j => j < i).size() < PENDING_KEPT)

  pure val GENESIS: Closed = {
    bal: Map("a" -> 3, "b" -> 2),
    held: Map("a" -> 0, "b" -> 0),
    head: Map("a" -> 0, "b" -> 0),
    pending: Map("a" -> Set(), "b" -> Set()),
    blocked: Map("a" -> false, "b" -> false),
    holding: Map("a" -> Set(), "b" -> Set()),
    issued: 5,
    decayed: 0,
    destroyed: 0,
  }

  var epoch: int
  var phase: str
  var signed: Set[Entry]
  var votes: Set[Vote]
  var certs: Set[Cert]
  var lodged: Set[Lodged]
  var frozen: Set[Freeze]
  // closed.get(e) is the state close(e) agreed; closed.get(-1) is genesis.
  var closed: int -> Closed
  var applied: Set[Entry]
  // Set when a close would apply two children of one entry, or a balance would go negative: never, if the rules hold.
  var alarms: Set[str]
  // Entries a faulty witness forged for a log account: bodies it can serve, under a checkpoint b's pinned key never
  // signed. A forgery is never an entry the owner signs (they differ in content, so in hash).
  var forged: Set[Entry]

  // The state certification in the current epoch starts from.
  def start: Closed = closed.get(epoch - 1)

  // Whether a late certificate (of the epoch before) for entry i of account a is in its window: that close left a
  // pending entries, and i builds on its agreed head. Any such i, listed or not: the leaf lists only PENDING_KEPT.
  def inWindow(a: Account, i: int): bool = start.pending.get(a).size() > 0 and up(i) == start.head.get(a)
  // Whether witness w may build on entry i of account a: it holds i's certificate from this epoch, or a late one.
  def usableAt(w: Witness, a: Account, i: int): bool =
    lodged.contains({ w: w, e: epoch, x: { acct: a, id: i } })
      or (lodged.contains({ w: w, e: epoch - 1, x: { acct: a, id: i } }) and inWindow(a, i))
  def stepHead(w: Witness, a: Account, cur: int): int = pick(IDS.filter(i => up(i) == cur and usableAt(w, a, i)), cur)
  // The deepest entry of a's chain witness w knows to be certified: the agreed head, then certificates it holds.
  def knownHead(w: Witness, a: Account): int = stepHead(w, a, stepHead(w, a, stepHead(w, a, start.head.get(a))))
  // What the chain from the agreed head to h already debits from the free balance (the entry resolving what the last
  // close held is paid from held).
  def chainCost(a: Account, h: int): int = sumAmounts(pathAbove(start.head.get(a), h).filter(i => not(inWindow(a, i))))

  action init = all {
    epoch' = 0,
    phase' = "certify",
    signed' = Set(),
    votes' = Set(),
    certs' = Set(),
    lodged' = Set(),
    frozen' = Set(),
    closed' = Map(-1 -> GENESIS),
    applied' = Set(),
    alarms' = Set(),
    forged' = Set(),
  }

  action unchangedExcept_signed = all { epoch' = epoch, phase' = phase, votes' = votes, certs' = certs, lodged' = lodged, frozen' = frozen, closed' = closed, applied' = applied, alarms' = alarms, forged' = forged }

  // An owner signs an entry into its log: any entry, so siblings too (equivocation).
  action sign(x: Entry): bool = all {
    not(signed.contains(x)),
    not(forged.contains(x)),
    signed' = signed.union(Set(x)),
    epoch' = epoch, phase' = phase, votes' = votes, certs' = certs, lodged' = lodged, frozen' = frozen, closed' = closed, applied' = applied, alarms' = alarms, forged' = forged,
  }

  // An honest witness votes by the rules: a member this epoch, the owner not frozen, the account not blocked, one entry
  // per height of an account per epoch, the entry building on the head it knows, and the debit covered by the agreed
  // balance. An account the last close left one entry pending takes only that entry again (paid from held), or a late
  // certificate.
  action honestVote(w: Witness, x: Entry): bool = {
    val a = x.acct
    val h = knownHead(w, a)
    val pendingHere = start.pending.get(a)
    val recertify = h == start.head.get(a) and pendingHere.size() > 0
    all {
      phase == "certify",
      members(epoch).contains(w),
      not(FAULTY.contains(w)),
      signed.contains(x),
      not(frozen.contains({ w: w, e: epoch, a: a })),
      not(start.blocked.get(a)),
      up(x.id) == h,
      votes.forall(v => not(v.w == w and v.e == epoch and v.x.acct == a and HEIGHT.get(v.x.id) == HEIGHT.get(x.id) and v.x.id != x.id)),
      if (recertify) pendingHere == Set(x.id) else AMOUNT.get(x.id) <= start.bal.get(a) - chainCost(a, h),
      votes' = votes.union(Set({ w: w, e: epoch, x: x })),
      epoch' = epoch, phase' = phase, signed' = signed, certs' = certs, lodged' = lodged, frozen' = frozen, closed' = closed, applied' = applied, alarms' = alarms, forged' = forged,
    }
  }

  // A Byzantine witness votes for anything, signed or not, as often as it likes.
  action byzantineVote(w: Witness, x: Entry): bool = all {
    phase == "certify",
    members(epoch).contains(w),
    FAULTY.contains(w),
    votes' = votes.union(Set({ w: w, e: epoch, x: x })),
    epoch' = epoch, phase' = phase, signed' = signed, certs' = certs, lodged' = lodged, frozen' = frozen, closed' = closed, applied' = applied, alarms' = alarms, forged' = forged,
  }

  // A faulty witness forges an entry for a log account (a tree whose checkpoint names b's origin, signed by its own key,
  // not b's pinned one), votes for it and serves its body to the close.
  action forge(w: Witness, x: Entry): bool = all {
    phase == "certify",
    members(epoch).contains(w),
    FAULTY.contains(w),
    LOG_ACCOUNTS.contains(x.acct),
    not(signed.contains(x)),
    forged' = forged.union(Set(x)),
    votes' = votes.union(Set({ w: w, e: epoch, x: x })),
    epoch' = epoch, phase' = phase, signed' = signed, certs' = certs, lodged' = lodged, frozen' = frozen, closed' = closed, applied' = applied, alarms' = alarms,
  }

  // An honest witness that has seen two conflicting entries of one owner stops voting for it until the epoch ends.
  action freeze(w: Witness, a: Account): bool = all {
    phase == "certify",
    members(epoch).contains(w),
    not(FAULTY.contains(w)),
    signed.exists(x => signed.exists(y => x.acct == a and conflicting(x, y))),
    frozen' = frozen.union(Set({ w: w, e: epoch, a: a })),
    epoch' = epoch, phase' = phase, signed' = signed, votes' = votes, certs' = certs, lodged' = lodged, closed' = closed, applied' = applied, alarms' = alarms, forged' = forged,
  }

  // Whoever requested the votes assembles a certificate once votes worth a quorum of this epoch's weight name one entry.
  action formCertificate(x: Entry): bool = all {
    phase == "certify",
    weightOf(epoch, votes.filter(v => v.e == epoch and v.x == x).map(v => v.w)) >= quorum(epoch),
    certs' = certs.union(Set({ e: epoch, x: x })),
    epoch' = epoch, phase' = phase, signed' = signed, votes' = votes, lodged' = lodged, frozen' = frozen, closed' = closed, applied' = applied, alarms' = alarms, forged' = forged,
  }

  // A certificate is lodged with an honest witness: one of this epoch, or a late one of the epoch before for an entry
  // building on the agreed head of an account the last close left pending entries for (the lodging window). A
  // certificate older than that is void.
  action lodge(w: Witness, c: Cert): bool = all {
    phase == "certify",
    members(epoch).contains(w),
    not(FAULTY.contains(w)),
    certs.contains(c),
    c.e == epoch or (c.e == epoch - 1 and inWindow(c.x.acct, c.x.id)),
    lodged' = lodged.union(Set({ w: w, e: c.e, x: c.x })),
    epoch' = epoch, phase' = phase, signed' = signed, votes' = votes, certs' = certs, frozen' = frozen, closed' = closed, applied' = applied, alarms' = alarms, forged' = forged,
  }

  // ---- the close of one account, given what the close's reveals made known ----
  // The bodies the close can be served: every entry an owner signed, and every forgery.
  def served(x: Entry): bool = signed.contains(x) or forged.contains(x)
  // What the close checks of a log account's body, deterministically: its anchor checkpoint verifies under the key the
  // state pins for the account. An owner's entries do; a forgery never does (the forger lacks the key). A personhood
  // account's body is checked by its key chain's signature, which no witness can forge either.
  def authentic(x: Entry): bool = served(x) and signed.contains(x)
  pure def usableIn(known: Set[Cert], c: Closed, e: int, a: Account, i: int): bool =
    known.contains({ e: e, x: { acct: a, id: i } })
      or (known.contains({ e: e - 1, x: { acct: a, id: i } }) and c.pending.get(a).size() > 0 and up(i) == c.head.get(a))
  pure def kids(known: Set[Cert], e: int, a: Account, cur: int): Set[int] =
    IDS.filter(i => up(i) == cur and known.contains({ e: e, x: { acct: a, id: i } }))
  pure def follow(known: Set[Cert], e: int, a: Account, cur: int): int = pick(kids(known, e, a, cur), cur)

  // What one account's close comes to before credits: { resolved, h1, h4, bal before credits, out, burnt, alarm }.
  pure def accountClose(c: Closed, known: Set[Cert], e: int, a: Account): { h1: int, head: int, bal: int, out: int, burnt: int, applied: Set[int], alarm: bool } = {
    // Step 2: a certificate (this epoch's, or a late one) for any entry building on the agreed head of an account the
    // last close held entries for resolves it, paid from the reserve, which must cover it.
    val resolved = if (c.pending.get(a).size() > 0) IDS.filter(i => up(i) == c.head.get(a) and usableIn(known, c, e, a, i)) else Set()
    val h1 = pick(resolved, c.head.get(a))
    val bal1 = c.bal.get(a) + c.held.get(a) - sumAmounts(resolved)
    val h2 = follow(known, e, a, h1)
    val h3 = follow(known, e, a, h2)
    val h4 = follow(known, e, a, h3)
    val chain = pathAbove(h1, h4).union(resolved)
    val twoKids = Set(h1, h2, h3).exists(cur => kids(known, e, a, cur).size() > 1)
    {
      h1: h1,
      head: h4,
      bal: bal1 - sumAmounts(pathAbove(h1, h4)),
      out: sumAmounts(chain.filter(i => not(BURN.get(i)))),
      burnt: sumAmounts(chain.filter(i => BURN.get(i))),
      applied: chain,
      alarm: twoKids or resolved.size() > 1 or sumAmounts(resolved) > c.held.get(a),
    }
  }

  // The close of the current epoch, from the reveals of witnesses worth a quorum. Honest revealers show every vote and
  // every certificate they hold; a Byzantine one hides any of its votes and claims any real certificate. Applied: each
  // account's certified chain (certificates revealed, or votes worth a quorum among the reveals). Pending: children of the
  // new head with a revealed vote, signed and covered, and held at the largest such debit, outside decay. Then credits,
  // decay (a quarter, rounded down) and issuance (1 per account).
  action close: bool = {
    nondet reveals = members(epoch).powerset().filter(s => weightOf(epoch, s) >= quorum(epoch)).oneOf()
    nondet hidden = votes.filter(v => v.e == epoch and FAULTY.contains(v.w)).powerset().oneOf()
    nondet claimed = certs.filter(c => c.e == epoch or c.e == epoch - 1).powerset().oneOf()
    val c = start
    val shown = votes.filter(v => v.e == epoch and reveals.contains(v.w) and not(hidden.contains(v)))
    val heldBy = lodged.filter(l => reveals.contains(l.w) and not(FAULTY.contains(l.w))).map(l => { e: l.e, x: l.x })
    val byzantine = if (reveals.exists(w => FAULTY.contains(w))) claimed else Set()
    val rebuilt = ENTRIES.filter(x => weightOf(epoch, shown.filter(v => v.x == x).map(v => v.w)) >= quorum(epoch)).map(x => { e: epoch, x: x })
    val known = heldBy.union(byzantine).union(rebuilt)
    val per = ACCOUNTS.mapBy(a => accountClose(c, known, epoch, a))
    val afterCredit = ACCOUNTS.mapBy(a => per.get(a).bal + per.get(other(a)).out)
    // An account left blocked and not resolved holds nothing: honest witnesses cast no vote for it, and an equivocation is
    // never held twice.
    val unresolvedBlock = ACCOUNTS.mapBy(a => c.blocked.get(a) and per.get(a).h1 == c.head.get(a))
    val nextHolding = ACCOUNTS.mapBy(a => IDS.filter(i =>
      up(i) == per.get(a).head
        and authentic({ acct: a, id: i })
        and shown.exists(v => v.x == { acct: a, id: i })
        and AMOUNT.get(i) <= afterCredit.get(a)
        and not(unresolvedBlock.get(a))))
    val nextHeld = ACCOUNTS.mapBy(a => maxAmount(nextHolding.get(a)))
    val beforeDecay = ACCOUNTS.mapBy(a => afterCredit.get(a) - nextHeld.get(a))
    val decay = ACCOUNTS.mapBy(a => if (beforeDecay.get(a) > 0) beforeDecay.get(a) / 4 else 0)
    val after: Closed = {
      bal: ACCOUNTS.mapBy(a => beforeDecay.get(a) - decay.get(a) + 1),
      held: nextHeld,
      head: ACCOUNTS.mapBy(a => per.get(a).head),
      pending: ACCOUNTS.mapBy(a => kept(nextHolding.get(a))),
      blocked: ACCOUNTS.mapBy(a => nextHolding.get(a).size() > 1),
      holding: nextHolding,
      issued: c.issued + ACCOUNTS.size(),
      decayed: c.decayed + ACCOUNTS.fold(0, (t, a) => t + decay.get(a)),
      destroyed: c.destroyed + ACCOUNTS.fold(0, (t, a) => t + per.get(a).burnt),
    }
    val newlyApplied = tuples(ACCOUNTS, IDS).filter(((a, i)) => per.get(a).applied.contains(i)).map(((a, i)) => { acct: a, id: i })
    val trouble =
      (if (ACCOUNTS.exists(a => per.get(a).alarm)) Set("two children applied") else Set())
        .union(if (ACCOUNTS.exists(a => per.get(a).bal < 0)) Set("negative balance") else Set())
    all {
      phase == "certify",
      closed' = closed.put(epoch, after),
      applied' = applied.union(newlyApplied),
      alarms' = alarms.union(trouble),
      epoch' = epoch + 1,
      phase' = if (epoch + 1 > LAST_EPOCH) "done" else "certify",
      signed' = signed, votes' = votes, certs' = certs, lodged' = lodged, frozen' = frozen, forged' = forged,
    }
  }

  action stutter = all {
    phase == "done",
    epoch' = epoch, phase' = phase, signed' = signed, votes' = votes, certs' = certs, lodged' = lodged, frozen' = frozen, closed' = closed, applied' = applied, alarms' = alarms, forged' = forged,
  }

  action step = any {
    nondet x = ENTRIES.oneOf()
    sign(x),
    nondet w = WITNESSES.oneOf()
    nondet x = signed.union(Set({ acct: "a", id: 1 })).oneOf()
    honestVote(w, x),
    nondet x = ENTRIES.oneOf()
    byzantineVote("w4", x),
    nondet x = ENTRIES.filter(x => LOG_ACCOUNTS.contains(x.acct)).oneOf()
    forge("w4", x),
    nondet w = WITNESSES.oneOf()
    nondet a = ACCOUNTS.oneOf()
    freeze(w, a),
    nondet x = ENTRIES.oneOf()
    formCertificate(x),
    nondet w = WITNESSES.oneOf()
    nondet c = certs.union(Set({ e: -9, x: { acct: "a", id: 1 } })).oneOf()
    lodge(w, c),
    close,
    stutter,
  }

  // ---- invariants ----
  // P1a within an epoch: no two conflicting entries are both certified.
  val noConflictingCertificates = certs.forall(c1 => certs.forall(c2 => c1.e == c2.e implies not(conflicting(c1.x, c2.x))))
  // P1a across the boundary: certificates whose validity overlaps (their epochs at most one apart) never conflict.
  val noConflictingCertificatesInWindow = certs.forall(c1 => certs.forall(c2 =>
    (c1.e - c2.e <= 1 and c2.e - c1.e <= 1) implies not(conflicting(c1.x, c2.x))))
  // P1a against the ledger: no certificate still within its lodging window conflicts with an applied entry.
  val noCertificateContradicted = certs.forall(c => c.e >= epoch - 1 implies applied.forall(y => not(conflicting(c.x, y))))
  // P4: the applied entries of every account form one chain.
  val oneHistory = applied.forall(x => applied.forall(y => not(conflicting(x, y))))
  // Every certificate of the epoch just closed is applied or held pending (listed or not): none is lost at the boundary.
  val nothingLost = epoch == 0 or certs.filter(c => c.e == epoch - 1).forall(c =>
    applied.contains(c.x) or closed.get(epoch - 1).holding.get(c.x.acct).contains(c.x.id))
  // P3: no negative balance, every debit covered when applied, and supply = issued - decayed - destroyed.
  val conservation = closed.keys().forall(k => {
    val s = closed.get(k)
    ACCOUNTS.forall(a => s.bal.get(a) >= 0 and s.held.get(a) >= 0)
      and ACCOUNTS.fold(0, (t, a) => t + s.bal.get(a) + s.held.get(a)) == s.issued - s.decayed - s.destroyed
  })
  val noAlarm = alarms == Set()
  // No entry a faulty witness forged is ever applied, or held pending by a close.
  val noForgedApplied = applied.forall(x => not(forged.contains(x)))
    and closed.keys().forall(k => ACCOUNTS.forall(a => closed.get(k).holding.get(a).forall(i => not(forged.contains({ acct: a, id: i })))))

  val safety = noConflictingCertificates and noConflictingCertificatesInWindow and noCertificateContradicted and oneHistory and nothingLost and conservation and noAlarm and noForgedApplied

  // ---- observations: behaviours a run should reach, so the invariants are not true for want of trying ----
  val appliedChain = applied.exists(x => HEIGHT.get(x.id) >= 2)
  // An entry a close left pending is applied by a later one (its late certificate, or certified again).
  val pendingResolved = closed.keys().exists(k => ACCOUNTS.exists(a => closed.get(k).pending.get(a).exists(i => applied.contains({ acct: a, id: i }))))
  // A late certificate from the epoch before is lodged after the boundary.
  val lateLodged = lodged.exists(l => l.e == epoch - 1)
  val equivocationHeld = closed.keys().exists(k => ACCOUNTS.exists(a => closed.get(k).blocked.get(a)))
  // An entry held but not listed (past PENDING_KEPT) is resolved by a later close, by its late certificate.
  val unlistedResolved = closed.keys().exists(k => ACCOUNTS.exists(a =>
    closed.get(k).holding.get(a).exists(i => not(closed.get(k).pending.get(a).contains(i)) and applied.contains({ acct: a, id: i }))))
  val certifiedEquivocator = certs.exists(c => signed.exists(y => conflicting(c.x, y)))
  // A forgery building on its account's agreed head was voted for when the epoch closed: one revealed vote would have held
  // it, had the close not checked its checkpoint.
  val forgeryAtHead = closed.keys().exists(k => k >= 0 and forged.exists(x =>
    up(x.id) == closed.get(k - 1).head.get(x.acct) and votes.exists(v => v.e == k and v.x == x)))
}
