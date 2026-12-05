// -*- mode: Bluespec; -*-
// intentic-ledger/1 (README.md): the agreement on one epoch's close. Every witness of the epoch commits to its reveal,
// reveals it, and the set then agrees on one close value by Tendermint's rounds (Buchman, Kwon, Milosevic 2018,
// Algorithm 1), weighted. A value stands for a whole close (the reveals it takes, its inputs and its state root): honest
// witnesses may start from different ones, since what each saw differs, and a Byzantine proposer may offer any of them.
//
// Counting (README, Counting and gossip): a tally counts each witness once per value, so a witness that signed prevotes
// (or precommits) for two values in one round counts toward both. `weightFor` sums the weight of the SET of witnesses
// with a message for the value: one message per witness per value, and none dropped for being a witness's second.
//
// Gossip: every message goes into one pool that every witness reads the moment it is sent. That over-approximates any
// delivery, relay and resending included: every honest guard below asks only that enough messages exist (more never
// disable it), and the steps a node takes on a timer or on a later round's messages (a nil vote, the next round) have
// no guard here, so a witness that has received fewer messages can do nothing this one cannot. Relay adds no signed
// message, only copies, so it needs no rule of its own.
//
// Left out, since each only restricts what an honest node does: validity (here every value is valid to every honest
// witness; a node prevotes only what it recomputed), and a node taking only the first proposal of a round it receives
// (here, any of them). Not modeled at all: how the witness set is chosen (scores, then convictions, jailing, the
// carried set). This is one close over one set, with faulty weight below a third, which is the assumption P1 states;
// keeping later sets under it is the job of evidence and the set rule, not of the agreement.
//
// Checked: P1b, that every quorum of close statements (precommits worth more than two thirds) for an epoch names the same
// value, so whoever counts gets one result; and that no honest witness reveals before it committed.
module close {
  type Witness = str
  type Value = str
  type Proposal = { r: int, v: Value, vr: int, from: Witness }
  type Vote = { r: int, w: Witness, v: Value }

  pure val WITNESSES: Set[Witness] = Set("w1", "w2", "w3", "w4")
  pure val FAULTY: Set[Witness] = Set("w4")
  pure val HONEST: Set[Witness] = WITNESSES.exclude(FAULTY)
  pure val WEIGHT: Witness -> int = Map("w1" -> 2, "w2" -> 2, "w3" -> 1, "w4" -> 2)
  pure def weightOf(ws: Set[Witness]): int = ws.fold(0, (s, w) => s + WEIGHT.get(w))
  pure val TOTAL: int = weightOf(WITNESSES)
  // More than two thirds, and more than a third (the faulty weight, 2, is below a third of 7).
  pure val QUORUM: int = (2 * TOTAL) / 3 + 1
  pure val THIRD: int = TOTAL / 3 + 1
  pure val ROUNDS: Set[int] = 0.to(3)
  pure val LAST_ROUND = 3
  pure val NIL: Value = "nil"
  pure val VALUES: Set[Value] = Set("v1", "v2", "v3")
  pure val ORDER: List[Witness] = ["w1", "w2", "w3", "w4"]
  // The proposer of a round: the members in an order the epoch fixes (by SHA-256 of ledger, epoch and witness), in turn.
  pure def proposer(r: int): Witness = ORDER[r % 4]

  var committed: Set[Witness]
  var revealed: Witness -> Value
  var round: Witness -> int
  var phaseOf: Witness -> str
  var lockedValue: Witness -> Value
  var lockedRound: Witness -> int
  var validValue: Witness -> Value
  var validRound: Witness -> int
  var proposals: Set[Proposal]
  var prevotes: Set[Vote]
  var precommits: Set[Vote]
  var decided: Witness -> Value

  // The weight of the witnesses with a message for v in round r: each once, whatever else it signed in that round.
  pure def weightFor(votes: Set[Vote], r: int, v: Value): int = weightOf(votes.filter(m => m.r == r and m.v == v).map(m => m.w))
  def polka(r: int, v: Value): bool = weightFor(prevotes, r, v) >= QUORUM
  def proposed(r: int, v: Value): bool = proposals.exists(p => p.r == r and p.v == v and p.from == proposer(r))

  action init = all {
    committed' = Set(),
    revealed' = WITNESSES.mapBy(_ => NIL),
    round' = WITNESSES.mapBy(_ => 0),
    phaseOf' = WITNESSES.mapBy(_ => "commit"),
    lockedValue' = WITNESSES.mapBy(_ => NIL),
    lockedRound' = WITNESSES.mapBy(_ => -1),
    validValue' = WITNESSES.mapBy(_ => NIL),
    validRound' = WITNESSES.mapBy(_ => -1),
    proposals' = Set(),
    prevotes' = Set(),
    precommits' = Set(),
    decided' = WITNESSES.mapBy(_ => NIL),
  }

  // The same protocol from the moment every honest witness has committed and revealed (some value each): for runs that
  // spend their steps on the rounds, where locks matter.
  action initAgreeing = all {
    nondet views = HONEST.setOfMaps(VALUES).oneOf()
    all {
      committed' = HONEST,
      revealed' = WITNESSES.mapBy(w => if (HONEST.contains(w)) views.get(w) else NIL),
      round' = WITNESSES.mapBy(_ => 0),
      phaseOf' = WITNESSES.mapBy(w => if (HONEST.contains(w)) "propose" else "commit"),
      lockedValue' = WITNESSES.mapBy(_ => NIL),
      lockedRound' = WITNESSES.mapBy(_ => -1),
      validValue' = WITNESSES.mapBy(_ => NIL),
      validRound' = WITNESSES.mapBy(_ => -1),
      proposals' = Set(),
      prevotes' = Set(),
      precommits' = Set(),
      decided' = WITNESSES.mapBy(_ => NIL),
    }
  }

  action keepAgreement = all {
    round' = round, lockedValue' = lockedValue, lockedRound' = lockedRound, validValue' = validValue, validRound' = validRound,
    proposals' = proposals, prevotes' = prevotes, precommits' = precommits, decided' = decided,
  }

  // Commit: the digest of what it will reveal, before it has seen any reveal.
  action commit(w: Witness): bool = all {
    phaseOf.get(w) == "commit",
    committed' = committed.union(Set(w)),
    phaseOf' = phaseOf.set(w, "reveal"),
    revealed' = revealed,
    keepAgreement,
  }

  // Reveal, once it has committed and commits worth a quorum are in (or its timer ran out, which the step allows too):
  // the value it computes from its own view.
  action reveal(w: Witness, v: Value): bool = all {
    phaseOf.get(w) == "reveal",
    committed.contains(w),
    revealed' = revealed.set(w, v),
    phaseOf' = phaseOf.set(w, "propose"),
    committed' = committed,
    keepAgreement,
  }

  action keepRest = all { committed' = committed, revealed' = revealed }

  // The round's proposer offers its valid value if it has one, else a close it builds from the reveals.
  action propose(w: Witness, v: Value): bool = {
    val r = round.get(w)
    all {
      HONEST.contains(w),
      proposer(r) == w,
      phaseOf.get(w) == "propose",
      not(proposals.exists(p => p.r == r and p.from == w)),
      val offer = if (validRound.get(w) >= 0) validValue.get(w) else v
      proposals' = proposals.union(Set({ r: r, v: offer, vr: validRound.get(w), from: w })),
      keepRest, phaseOf' = phaseOf, round' = round, lockedValue' = lockedValue, lockedRound' = lockedRound, validValue' = validValue, validRound' = validRound,
      prevotes' = prevotes, precommits' = precommits, decided' = decided,
    }
  }

  // Prevote for the proposal unless locked on another value (lines 22-33), or nil when the proposal's timer runs out.
  action prevote(w: Witness, v: Value): bool = {
    val r = round.get(w)
    val acceptable = proposals.exists(p =>
      p.r == r and p.from == proposer(r) and p.v == v and (
        (p.vr == -1 and (lockedRound.get(w) == -1 or lockedValue.get(w) == v))
          or (p.vr >= 0 and p.vr < r and polka(p.vr, v) and (lockedRound.get(w) <= p.vr or lockedValue.get(w) == v))))
    all {
      HONEST.contains(w),
      phaseOf.get(w) == "propose",
      v == NIL or acceptable,
      prevotes' = prevotes.union(Set({ r: r, w: w, v: v })),
      phaseOf' = phaseOf.set(w, "prevote"),
      keepRest, round' = round, lockedValue' = lockedValue, lockedRound' = lockedRound, validValue' = validValue, validRound' = validRound,
      proposals' = proposals, precommits' = precommits, decided' = decided,
    }
  }

  // Precommit a value with a proposal and prevotes worth a quorum, locking on it (lines 36-43); nil otherwise, on a
  // quorum of nil prevotes or the prevote timer.
  action precommit(w: Witness, v: Value): bool = {
    val r = round.get(w)
    val locks = v != NIL and proposed(r, v) and polka(r, v)
    all {
      HONEST.contains(w),
      phaseOf.get(w) == "prevote",
      v == NIL or locks,
      precommits' = precommits.union(Set({ r: r, w: w, v: v })),
      phaseOf' = phaseOf.set(w, "precommit"),
      lockedValue' = if (locks) lockedValue.set(w, v) else lockedValue,
      lockedRound' = if (locks) lockedRound.set(w, r) else lockedRound,
      validValue' = if (locks) validValue.set(w, v) else validValue,
      validRound' = if (locks) validRound.set(w, r) else validRound,
      keepRest, round' = round, proposals' = proposals, prevotes' = prevotes, decided' = decided,
    }
  }

  // Line 36's other half: a witness past prevoting that sees a proposal with a polka in its round remembers it as valid.
  action noteValid(w: Witness, v: Value): bool = {
    val r = round.get(w)
    all {
      HONEST.contains(w),
      phaseOf.get(w) == "precommit",
      proposed(r, v),
      polka(r, v),
      validValue' = validValue.set(w, v),
      validRound' = validRound.set(w, r),
      keepRest, phaseOf' = phaseOf, round' = round, lockedValue' = lockedValue, lockedRound' = lockedRound,
      proposals' = proposals, prevotes' = prevotes, precommits' = precommits, decided' = decided,
    }
  }

  // Decide a proposed value with precommits worth a quorum in its round (line 49).
  action decide(w: Witness, r: int, v: Value): bool = all {
    HONEST.contains(w),
    decided.get(w) == NIL,
    v != NIL,
    proposed(r, v),
    weightFor(precommits, r, v) >= QUORUM,
    decided' = decided.set(w, v),
    keepRest, phaseOf' = phaseOf, round' = round, lockedValue' = lockedValue, lockedRound' = lockedRound, validValue' = validValue, validRound' = validRound,
    proposals' = proposals, prevotes' = prevotes, precommits' = precommits,
  }

  // A timer runs out, or messages of a higher round arrive: on to the next round (an asynchronous network allows any
  // order, which covers the round skip of line 55 and every timeout).
  action nextRound(w: Witness): bool = all {
    HONEST.contains(w),
    phaseOf.get(w) != "commit",
    phaseOf.get(w) != "reveal",
    round.get(w) < LAST_ROUND,
    round' = round.set(w, round.get(w) + 1),
    phaseOf' = phaseOf.set(w, "propose"),
    keepRest, lockedValue' = lockedValue, lockedRound' = lockedRound, validValue' = validValue, validRound' = validRound,
    proposals' = proposals, prevotes' = prevotes, precommits' = precommits, decided' = decided,
  }

  // A Byzantine witness equivocates as hard as it can: in one step it sends, for one round, every proposal (each value,
  // each validRound), or a prevote for every value and nil, or a precommit for every value and nil. Every honest rule
  // only asks whether enough messages exist, so more Byzantine messages never disable an honest step: this adversary can
  // do whatever one sending fewer can, and random runs reach the dangerous interleavings far sooner.
  action byzantine(w: Witness, r: int, kind: int): bool = all {
    FAULTY.contains(w),
    val everyValue = VALUES.union(Set(NIL))
    if (kind == 0) all { proposals' = proposals.union(tuples(VALUES, Set(-1, 0, 1, 2)).map(((v, vr)) => { r: r, v: v, vr: vr, from: w })), prevotes' = prevotes, precommits' = precommits }
    else if (kind == 1) all { prevotes' = prevotes.union(everyValue.map(v => { r: r, w: w, v: v })), proposals' = proposals, precommits' = precommits }
    else all { precommits' = precommits.union(everyValue.map(v => { r: r, w: w, v: v })), proposals' = proposals, prevotes' = prevotes },
    keepRest, phaseOf' = phaseOf, round' = round, lockedValue' = lockedValue, lockedRound' = lockedRound, validValue' = validValue, validRound' = validRound,
    decided' = decided,
  }

  action step = any {
    nondet w = HONEST.oneOf()
    commit(w),
    nondet w = HONEST.oneOf()
    nondet v = VALUES.oneOf()
    reveal(w, v),
    nondet w = HONEST.oneOf()
    nondet v = VALUES.oneOf()
    propose(w, v),
    nondet w = HONEST.oneOf()
    nondet v = VALUES.union(Set(NIL)).oneOf()
    prevote(w, v),
    nondet w = HONEST.oneOf()
    nondet v = VALUES.union(Set(NIL)).oneOf()
    precommit(w, v),
    nondet w = HONEST.oneOf()
    nondet v = VALUES.oneOf()
    noteValid(w, v),
    nondet w = HONEST.oneOf()
    nondet r = ROUNDS.oneOf()
    nondet v = VALUES.oneOf()
    decide(w, r, v),
    nondet w = HONEST.oneOf()
    nextRound(w),
    nondet r = ROUNDS.oneOf()
    nondet kind = Set(0, 1, 2).oneOf()
    byzantine("w4", r, kind),
  }

  // P1b: precommits worth a quorum, in whatever rounds, never name two different values; so every honest witness that
  // decides, decides the same close.
  val oneClose = VALUES.forall(v1 => VALUES.forall(v2 =>
    (ROUNDS.exists(r1 => weightFor(precommits, r1, v1) >= QUORUM) and ROUNDS.exists(r2 => weightFor(precommits, r2, v2) >= QUORUM)) implies v1 == v2))
  val agreement = HONEST.forall(a => HONEST.forall(b => (decided.get(a) != NIL and decided.get(b) != NIL) implies decided.get(a) == decided.get(b)))
  // Commit before reveal: no honest witness has a reveal without a commit.
  val commitBeforeReveal = HONEST.forall(w => revealed.get(w) != NIL implies committed.contains(w))
  val safety = oneClose and agreement and commitBeforeReveal

  // Observations: a decision, a decision after round 0, two honest witnesses locked on different values, and a quorum
  // that only reaches the bar by counting a witness that also signed for another value in that round.
  val someDecision = HONEST.exists(w => decided.get(w) != NIL)
  val lateDecision = HONEST.exists(w => decided.get(w) != NIL and round.get(w) > 0)
  val splitLocks = HONEST.exists(a => HONEST.exists(b => lockedValue.get(a) != NIL and lockedValue.get(b) != NIL and lockedValue.get(a) != lockedValue.get(b)))
  pure def singleFor(votes: Set[Vote], r: int, v: Value): int =
    weightOf(votes.filter(m => m.r == r and m.v == v and not(votes.exists(o => o.r == r and o.w == m.w and o.v != v))).map(m => m.w))
  pure def countedTwice(votes: Set[Vote]): bool =
    ROUNDS.exists(r => VALUES.exists(v => weightFor(votes, r, v) >= QUORUM and singleFor(votes, r, v) < QUORUM))
  val equivocationCounted = countedTwice(prevotes) or countedTwice(precommits)
}
