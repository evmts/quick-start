/- Run lean verify/Counter.lean with Lean 4.35.
   Model the successful, non-overflowing increments in src/counting.spec.ts.
   Each queued transaction is included at the next mine. Failed calls, reads,
   and simulations have no persistent effect. This concerns the lesson's
   single-writer schedule, not consensus or arbitrary mempool policies. -/
namespace Counter

inductive Action where
  | enqueue | mine | readOnly | simulate | revertCall
  deriving DecidableEq

structure State where
  visible : Nat
  pending : Nat
  deriving DecidableEq

def step (s : State) : Action → State
  | .enqueue => { s with pending := s.pending + 1 }
  | .mine => ⟨s.visible + s.pending, 0⟩
  | _ => s

def run (s : State) (actions : List Action) := actions.foldl step s
def total (s : State) := s.visible + s.pending

theorem split (s : State) (before after : List Action) :
    run s (before ++ after) = run (run s before) after := by
  simp [run]

theorem conserve (s : State) (actions : List Action) :
    total (run s actions) = total s + actions.count .enqueue := by
  induction actions generalizing s with
  | nil => simp [run]
  | cons a rest ih =>
    change total (run (step s a) rest) = _
    rw [ih]
    cases a <;> simp [step, total] <;> omega

theorem stable_before_mining (s : State) (actions : List Action)
    (h : Action.mine ∉ actions) : (run s actions).visible = s.visible := by
  induction actions generalizing s with
  | nil => rfl
  | cons a rest ih =>
    simp only [List.mem_cons, not_or] at h
    change (run (step s a) rest).visible = _
    rw [ih _ h.2]
    cases a <;> simp_all [step]

theorem mine_once (s : State) (actions : List Action) :
    run s (actions ++ [.mine]) = ⟨total s + actions.count .enqueue, 0⟩ := by
  rw [split, ← conserve]
  rfl

theorem empty_blocks_do_not_replay (s : State) (before after : List Action) :
    run s (before ++ [.mine, .mine] ++ after) = run s (before ++ [.mine] ++ after) := by
  simp only [run, List.foldl_append, List.foldl_cons, List.foldl_nil, step, Nat.add_zero]

theorem aborted_write (s : State) (before after : List Action) :
    run s (before ++ (.simulate :: .revertCall :: after)) = run s (before ++ after) := by
  rw [split, split s before after]
  rfl

theorem visible_monotone (s : State) (actions : List Action) :
    s.visible ≤ (run s actions).visible := by
  induction actions generalizing s with
  | nil => exact Nat.le_refl _
  | cons a rest ih =>
    apply Nat.le_trans _ (ih (step s a))
    cases a <;> simp [step]

-- Project the batches in src/counterHistory.spec.ts onto a single deployment.
-- A successful write to a different address leaves this counter unchanged.
def forAddress (id : Nat) (writes : List Nat) : List Action :=
  writes.map fun target => if target = id then .enqueue else .readOnly

theorem own_writes (id : Nat) (writes : List Nat) :
    (forAddress id writes).count .enqueue = writes.count id := by
  induction writes with
  | nil => rfl
  | cons target rest ih =>
    by_cases h : target = id
    · subst target
      simpa [forAddress, List.count_cons] using ih
    · simp [forAddress, h] at ih ⊢
      exact ih

def mineBatches (id : Nat) (initial : State) (blocks : List (List Nat)) : State :=
  blocks.foldl (fun s writes => run s (forAddress id writes ++ [.mine])) initial

-- Every historical read after mining is determined by the prefix of blocks
-- at that height, including empty blocks and repeated writes within a block.
theorem history_at_height (id initial : Nat) (blocks : List (List Nat)) :
    mineBatches id ⟨initial, 0⟩ blocks = ⟨initial + blocks.flatten.count id, 0⟩ := by
  induction blocks generalizing initial with
  | nil => simp [mineBatches]
  | cons writes rest ih =>
    change mineBatches id (run ⟨initial, 0⟩ (forAddress id writes ++ [.mine])) rest = _
    rw [mine_once, own_writes, ih]
    simp [total, List.count_append, Nat.add_assoc]

theorem same_writes_any_batching (id initial : Nat) (left right : List (List Nat))
    (same : left.flatten.count id = right.flatten.count id) :
    mineBatches id ⟨initial, 0⟩ left = mineBatches id ⟨initial, 0⟩ right := by
  rw [history_at_height, history_at_height, same]

end Counter
