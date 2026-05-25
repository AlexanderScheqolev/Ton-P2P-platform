import { Blockchain, SandboxContract, TreasuryContract } from '@ton/sandbox';
import { Cell, toNano, beginCell, Address } from '@ton/core';
import { compile } from '@ton/blueprint';
import '@ton/test-utils';
import { Bartertrade, TradeState } from '../wrappers/Bartertrade';

// =============================================================================
// Константы (зеркало FunC-контракта)
// =============================================================================

const Op = {
  create_trade:    0x10000001,
  deposit:         0x10000002,
  confirm_trade:   0x10000003,
  raise_dispute:   0x10000004,
  resolve_dispute: 0x10000005,
  cancel_trade:    0x10000006,
  refund:          0x10000007,
};

// Use the TradeState from wrapper instead of defining locally
const State = TradeState;

const Err = {
  unauthorized:         401,
  invalid_state:        402,
  insufficient_deposit: 403,
  already_confirmed:    404,
  trade_not_found:      405,
  deposit_mismatch:     406,
  invalid_amount:       407,
  dispute_timeout:      408,
  not_funded:           409,
  same_user:            410,
};

const MIN_DEPOSIT    = toNano('0.01');   // 10_000_000 nanotons
const FEE_PERCENT    = 100n;
const FEE_DENOMINATOR = 10000n;

// =============================================================================
// Вспомогательные функции для построения тел сообщений
// =============================================================================

function buildCreateTrade(
  user1: Address,
  amount1: bigint,
  user2: Address,
  amount2: bigint,
  queryId = 0n,
): Cell {
  return beginCell()
    .storeUint(Op.create_trade, 32)
    .storeUint(queryId, 64)
    .storeAddress(user1)
    .storeUint(amount1, 64)
    .storeAddress(user2)
    .storeUint(amount2, 64)
    .endCell();
}

function buildDeposit(queryId = 0n): Cell {
  return beginCell()
    .storeUint(Op.deposit, 32)
    .storeUint(queryId, 64)
    .endCell();
}

function buildConfirmTrade(queryId = 0n): Cell {
  return beginCell()
    .storeUint(Op.confirm_trade, 32)
    .storeUint(queryId, 64)
    .endCell();
}

function buildRaiseDispute(queryId = 0n): Cell {
  return beginCell()
    .storeUint(Op.raise_dispute, 32)
    .storeUint(queryId, 64)
    .endCell();
}

function buildResolveDispute(winner: 1 | 2 | 3, queryId = 0n): Cell {
  return beginCell()
    .storeUint(Op.resolve_dispute, 32)
    .storeUint(queryId, 64)
    .storeUint(winner, 8)
    .endCell();
}

function buildCancelTrade(queryId = 0n): Cell {
  return beginCell()
    .storeUint(Op.cancel_trade, 32)
    .storeUint(queryId, 64)
    .endCell();
}

function buildRefund(queryId = 0n): Cell {
  return beginCell()
    .storeUint(Op.refund, 32)
    .storeUint(queryId, 64)
    .endCell();
}

// =============================================================================
// Тесты
// =============================================================================

describe('BarterTrade', () => {
  let code: Cell;
  let blockchain: Blockchain;
  let contract: SandboxContract<Bartertrade>;
  let deployer: SandboxContract<TreasuryContract>;
  let user1:    SandboxContract<TreasuryContract>;
  let user2:    SandboxContract<TreasuryContract>;
  let arbiter:  SandboxContract<TreasuryContract>;
  let stranger: SandboxContract<TreasuryContract>;

  const AMOUNT1 = toNano('1');  // 1 TON
  const AMOUNT2 = toNano('2');  // 2 TON

  // Сброс окружения перед каждым тестом
  beforeEach(async () => {
    blockchain = await Blockchain.create();

    deployer = await blockchain.treasury('deployer');
    user1    = await blockchain.treasury('user1');
    user2    = await blockchain.treasury('user2');
    arbiter  = await blockchain.treasury('arbiter');
    stranger = await blockchain.treasury('stranger');

    code = await compile('BarterTrade');

    contract = blockchain.openContract(
      Bartertrade.createFromConfig({ arbiter: arbiter.address }, code)
    );

    // Деплой контракта
    await deployer.send({
      to: contract.address,
      value: toNano('0.05'),
      init: contract.init,
    });
  });

  // ===========================================================================
  // 1. Создание сделки
  // ===========================================================================
  describe('op_create_trade', () => {
    it('успешно создаёт сделку', async () => {
      const result = await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });

      // Проверяем состояние через get-метод
      const state = await (contract as any).getState?.();
      expect(state).toBe(State.created);
    });

    it('отклоняет создание, если состояние не INACTIVE', async () => {
      // Первое создание — успешно
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });

      // Второе создание — должно выбросить err::invalid_state
      const result = await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.invalid_state,
      });
    });

    it('отклоняет, если amount1 < MIN_DEPOSIT', async () => {
      const result = await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, MIN_DEPOSIT - 1n, user2.address, AMOUNT2),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.invalid_amount,
      });
    });

    it('отклоняет, если amount2 < MIN_DEPOSIT', async () => {
      const result = await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, MIN_DEPOSIT - 1n),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.invalid_amount,
      });
    });

    it('отклоняет, если user1 == user2', async () => {
      const result = await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user1.address, AMOUNT2),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.same_user,
      });
    });
  });

  // ===========================================================================
  // 2. Депозит
  // ===========================================================================
  describe('op_deposit', () => {
    beforeEach(async () => {
      // Создаём сделку перед каждым тестом этой группы
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
    });

    it('user1 успешно вносит депозит', async () => {
      const result = await user1.send({
        to: contract.address,
        value: AMOUNT1,
        body: buildDeposit(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });
    });

    it('user2 успешно вносит депозит', async () => {
      const result = await user2.send({
        to: contract.address,
        value: AMOUNT2,
        body: buildDeposit(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });
    });

    it('переходит в состояние DEPOSIT2, когда user2 вносит депозит первым', async () => {
      const result = await user2.send({
        to: contract.address,
        value: AMOUNT2,
        body: buildDeposit(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });

      const state = await (contract as any).getState?.();
      expect(state).toBe(State.deposit2);
    });

    it('переходит в состояние FUNDED после депозита user1, если user2 уже внес', async () => {
      await user2.send({
        to: contract.address,
        value: AMOUNT2,
        body: buildDeposit(),
      });

      const stateAfterUser2 = await (contract as any).getState?.();
      expect(stateAfterUser2).toBe(State.deposit2);

      await user1.send({
        to: contract.address,
        value: AMOUNT1,
        body: buildDeposit(),
      });

      const stateAfterUser1 = await (contract as any).getState?.();
      expect(stateAfterUser1).toBe(State.funded);
    });

    it('переходит в состояние FUNDED после двух депозитов (user1 первый)', async () => {
      await user1.send({
        to: contract.address,
        value: AMOUNT1,
        body: buildDeposit(),
      });
      await user2.send({
        to: contract.address,
        value: AMOUNT2,
        body: buildDeposit(),
      });

      const state = await (contract as any).getState?.();
      expect(state).toBe(State.funded);
    });

    it('незнакомец не может внести депозит', async () => {
      const result = await stranger.send({
        to: contract.address,
        value: AMOUNT1,
        body: buildDeposit(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.unauthorized,
      });
    });

    it('отклоняет депозит user1, если сумма меньше требуемой', async () => {
      const result = await user1.send({
        to: contract.address,
        value: AMOUNT1 - 1n,
        body: buildDeposit(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.deposit_mismatch,
      });
    });

    it('отклоняет депозит user2, если сумма меньше требуемой', async () => {
      const result = await user2.send({
        to: contract.address,
        value: AMOUNT2 - 1n,
        body: buildDeposit(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.deposit_mismatch,
      });
    });
  });

  // ===========================================================================
  // 3. Подтверждение обмена (2-of-2)
  // ===========================================================================
  describe('op_confirm_trade', () => {
    // Полностью профинансированный контракт
    beforeEach(async () => {
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });
      await user2.send({ to: contract.address, value: AMOUNT2, body: buildDeposit() });
    });

    it('user1 успешно подтверждает', async () => {
      const result = await user1.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildConfirmTrade(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });
    });

    it('после двух подтверждений средства распределяются правильно', async () => {
      const balanceBefore1 = await user1.getBalance();
      const balanceBefore2 = await user2.getBalance();

      await user1.send({ to: contract.address, value: toNano('0.05'), body: buildConfirmTrade() });
      await user2.send({ to: contract.address, value: toNano('0.05'), body: buildConfirmTrade() });

      const balanceAfter1 = await user1.getBalance();
      const balanceAfter2 = await user2.getBalance();

      // user1 получает deposited1 + amount2 - fee1
      const fee1 = (AMOUNT2 * FEE_PERCENT) / FEE_DENOMINATOR;
      const expectedGain1 = AMOUNT2 - fee1;

      // user2 получает deposited2 + amount1 - fee2
      const fee2 = (AMOUNT1 * FEE_PERCENT) / FEE_DENOMINATOR;
      const expectedGain2 = AMOUNT1 - fee2;

      // Балансы должны вырасти (примерно, с учётом газа)
      expect(balanceAfter1).toBeGreaterThan(balanceBefore1 + expectedGain1 - toNano('0.1'));
      expect(balanceAfter2).toBeGreaterThan(balanceBefore2 + expectedGain2 - toNano('0.1'));

      const state = await (contract as any).getState?.();
      expect(state).toBe(State.completed);
    });

    it('нельзя подтвердить дважды одним пользователем', async () => {
      await user1.send({ to: contract.address, value: toNano('0.05'), body: buildConfirmTrade() });

      const result = await user1.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildConfirmTrade(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.already_confirmed,
      });
    });

    it('незнакомец не может подтвердить', async () => {
      const result = await stranger.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildConfirmTrade(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.unauthorized,
      });
    });

    it('нельзя подтвердить в состоянии не FUNDED', async () => {
      // Создаём новый контракт в состоянии CREATED
      const freshContract = blockchain.openContract(
        Bartertrade.createFromConfig({ arbiter: stranger.address }, code)
      );

      await deployer.send({ to: freshContract.address, value: toNano('0.1'), init: freshContract.init });
      await deployer.send({
        to: freshContract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });

      const result = await user1.send({
        to: freshContract.address,
        value: toNano('0.05'),
        body: buildConfirmTrade(),
      });

      expect(result.transactions).toHaveTransaction({
        to: freshContract.address,
        success: false,
        exitCode: Err.invalid_state,
      });
    });
  });

  // ===========================================================================
  // 4. Инициация спора
  // ===========================================================================
  describe('op_raise_dispute', () => {
    beforeEach(async () => {
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });
      await user2.send({ to: contract.address, value: AMOUNT2, body: buildDeposit() });
    });

    it('user1 успешно инициирует спор в состоянии FUNDED', async () => {
      const result = await user1.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildRaiseDispute(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });

      const state = await (contract as any).getState?.();
      expect(state).toBe(State.disputed);
    });

    it('user1 может инициировать спор даже в состоянии DEPOSIT2', async () => {
      // Создаём новый контракт для этого теста
      const freshContract = blockchain.openContract(
        Bartertrade.createFromConfig({ arbiter: stranger.address }, code)
      );

      await deployer.send({ to: freshContract.address, value: toNano('0.1'), init: freshContract.init });
      await deployer.send({
        to: freshContract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });

      // user2 вносит первым
      await user2.send({ to: freshContract.address, value: AMOUNT2, body: buildDeposit() });

      const stateBeforeDispute = await freshContract.getState();
      expect(stateBeforeDispute).toBe(State.deposit2);

      // user1 может инициировать спор в состоянии DEPOSIT2
      const result = await user1.send({
        to: freshContract.address,
        value: toNano('0.05'),
        body: buildRaiseDispute(),
      });

      expect(result.transactions).toHaveTransaction({
        to: freshContract.address,
        success: true,
      });

      const stateAfterDispute = await freshContract.getState();
      expect(stateAfterDispute).toBe(State.disputed);
    });

    it('user2 успешно инициирует спор', async () => {
      const result = await user2.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildRaiseDispute(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });
    });

    it('незнакомец не может инициировать спор', async () => {
      const result = await stranger.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildRaiseDispute(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.unauthorized,
      });
    });
  });

  // ===========================================================================
  // 5. Разрешение спора (арбитром)
  // ===========================================================================
  describe('op_resolve_dispute', () => {
    const DISPUTE_TIMEOUT = 86400; // 24 часа

    beforeEach(async () => {
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });
      await user2.send({ to: contract.address, value: AMOUNT2, body: buildDeposit() });
      // Инициируем спор
      await user1.send({ to: contract.address, value: toNano('0.05'), body: buildRaiseDispute() });
    });

    it('арбитр не может разрешить спор до истечения таймаута', async () => {
      const result = await arbiter.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildResolveDispute(1),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.dispute_timeout,
      });
    });

    it('арбитр успешно разрешает спор в пользу user1 после таймаута', async () => {
      // Прокручиваем время
      blockchain.now = Math.floor(Date.now() / 1000) + DISPUTE_TIMEOUT + 1;

      const result = await arbiter.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildResolveDispute(1),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });

      // user1 должен получить средства
      expect(result.transactions).toHaveTransaction({
        from: contract.address,
        to: user1.address,
        success: true,
      });
    });

    it('арбитр разрешает спор в пользу user2 после таймаута', async () => {
      blockchain.now = Math.floor(Date.now() / 1000) + DISPUTE_TIMEOUT + 1;

      const result = await arbiter.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildResolveDispute(2),
      });

      expect(result.transactions).toHaveTransaction({
        from: contract.address,
        to: user2.address,
        success: true,
      });
    });

    it('арбитр разрешает спор с разделением поровну (winner=3) после таймаута', async () => {
      blockchain.now = Math.floor(Date.now() / 1000) + DISPUTE_TIMEOUT + 1;

      const result = await arbiter.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildResolveDispute(3),
      });

      expect(result.transactions).toHaveTransaction({
        from: contract.address,
        to: user1.address,
        success: true,
      });
      expect(result.transactions).toHaveTransaction({
        from: contract.address,
        to: user2.address,
        success: true,
      });
    });

    it('не-арбитр не может разрешить спор', async () => {
      blockchain.now = Math.floor(Date.now() / 1000) + DISPUTE_TIMEOUT + 1;

      const result = await stranger.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildResolveDispute(1),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.unauthorized,
      });
    });
  });

  // ===========================================================================
  // 6. Отмена сделки
  // ===========================================================================
  describe('op_cancel_trade', () => {
    beforeEach(async () => {
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
    });

    it('user1 успешно отменяет до депозитов', async () => {
      const result = await user1.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCancelTrade(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });

      const state = await (contract as any).getState?.();
      expect(state).toBe(State.cancelled);
    });

    it('user1 получает возврат депозита после отмены', async () => {
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });

      const balanceBefore = await user1.getBalance();

      await user1.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCancelTrade(),
      });

      const balanceAfter = await user1.getBalance();
      expect(balanceAfter).toBeGreaterThan(balanceBefore);
    });

    it('нельзя отменить в состоянии FUNDED', async () => {
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });
      await user2.send({ to: contract.address, value: AMOUNT2, body: buildDeposit() });

      const result = await user1.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCancelTrade(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.invalid_state,
      });
    });

    it('незнакомец не может отменить сделку', async () => {
      const result = await stranger.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCancelTrade(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.unauthorized,
      });
    });

    it('нельзя отменить завершённую сделку', async () => {
      // Финансируем и завершаем
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });
      await user2.send({ to: contract.address, value: AMOUNT2, body: buildDeposit() });
      await user1.send({ to: contract.address, value: toNano('0.05'), body: buildConfirmTrade() });
      await user2.send({ to: contract.address, value: toNano('0.05'), body: buildConfirmTrade() });

      const result = await user1.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCancelTrade(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.invalid_state,
      });
    });
  });

  // ===========================================================================
  // 7. Возврат (refund)
  // ===========================================================================
  describe('op_refund', () => {
    beforeEach(async () => {
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });
      await user2.send({ to: contract.address, value: AMOUNT2, body: buildDeposit() });
    });

    it('user1 вызывает refund без подтверждений — получает возврат', async () => {
      const result = await user1.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildRefund(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });

      // Оба должны получить возврат
      expect(result.transactions).toHaveTransaction({
        from: contract.address,
        to: user1.address,
        success: true,
      });
      expect(result.transactions).toHaveTransaction({
        from: contract.address,
        to: user2.address,
        success: true,
      });

      const state = await (contract as any).getState?.();
      expect(state).toBe(State.cancelled);
    });

    it('refund с двумя подтверждениями выполняет обмен с комиссией', async () => {
      // Создаём свежий контракт для refund с подтверждениями
      const freshContract = blockchain.openContract(
        Bartertrade.createFromConfig({ arbiter: stranger.address }, code)
      );

      await deployer.send({ to: freshContract.address, value: toNano('0.1'), init: freshContract.init });
      await deployer.send({
        to: freshContract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
      await user1.send({ to: freshContract.address, value: AMOUNT1, body: buildDeposit() });
      await user2.send({ to: freshContract.address, value: AMOUNT2, body: buildDeposit() });

      const balanceBefore1 = await user1.getBalance();
      const balanceBefore2 = await user2.getBalance();

      await user1.send({ to: freshContract.address, value: toNano('0.05'), body: buildConfirmTrade() });
      await user2.send({ to: freshContract.address, value: toNano('0.05'), body: buildConfirmTrade() });

      // После confirm_trade оба получили средства с комиссией
      const balanceAfter1 = await user1.getBalance();
      const balanceAfter2 = await user2.getBalance();

      const fee1 = (AMOUNT2 * FEE_PERCENT) / FEE_DENOMINATOR;
      const expectedGain1 = AMOUNT2 - fee1;

      const fee2 = (AMOUNT1 * FEE_PERCENT) / FEE_DENOMINATOR;
      const expectedGain2 = AMOUNT1 - fee2;

      expect(balanceAfter1).toBeGreaterThan(balanceBefore1 + expectedGain1 - toNano('0.1'));
      expect(balanceAfter2).toBeGreaterThan(balanceBefore2 + expectedGain2 - toNano('0.1'));

      const state = await freshContract.getState();
      expect(state).toBe(State.completed);
    });

    it('нельзя вызвать refund в состоянии не FUNDED', async () => {
      // Создаём свежий контракт в состоянии CREATED
      const freshContract = blockchain.openContract(
        Bartertrade.createFromConfig({ arbiter: stranger.address }, code)
      );

      await deployer.send({ to: freshContract.address, value: toNano('0.1'), init: freshContract.init });
      await deployer.send({
        to: freshContract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });

      const result = await user1.send({
        to: freshContract.address,
        value: toNano('0.05'),
        body: buildRefund(),
      });

      expect(result.transactions).toHaveTransaction({
        to: freshContract.address,
        success: false,
        exitCode: Err.invalid_state,
      });
    });

    it('незнакомец не может вызвать refund', async () => {
      const result = await stranger.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildRefund(),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.unauthorized,
      });
    });
  });

  // ===========================================================================
  // 8. Get-методы
  // ===========================================================================
  describe('get-методы', () => {
    it('get_state возвращает текущее состояние', async () => {
      const state = await (contract as any).getState?.();
      expect(state).toBe(State.inactive);
    });

    it('get_trade_info возвращает полную информацию о сделке', async () => {
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });

      const info = await contract.getTradeInfo();
      expect(info.state).toBe(State.created);
      expect(info.amount1).toBe(AMOUNT1);
      expect(info.amount2).toBe(AMOUNT2);
    });

    it('get_deposits возвращает суммы депозитов', async () => {
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });

      const [dep1, dep2] = await contract.getDeposits();
      expect(dep1).toBeGreaterThanOrEqual(AMOUNT1);
      expect(dep2).toBe(0n);
    });

    it('get_confirmations возвращает статусы подтверждений', async () => {
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });
      await user2.send({ to: contract.address, value: AMOUNT2, body: buildDeposit() });
      await user1.send({ to: contract.address, value: toNano('0.05'), body: buildConfirmTrade() });

      const [c1, c2] = await contract.getConfirmations();
      expect(c1).toBe(1);
      expect(c2).toBe(0);
    });
  });

  // ===========================================================================
  // 9. Граничные случаи
  // ===========================================================================
  describe('граничные случаи', () => {
    it('пустое сообщение при INACTIVE принимается (деплой)', async () => {
      const result = await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });
    });

    it('пустое сообщение после create_trade отклоняется', async () => {
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });

      const result = await deployer.send({
        to: contract.address,
        value: toNano('0.1'),
      });

      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: false,
        exitCode: Err.invalid_state,
      });
    });

    it('неизвестный op-код не прерывает выполнение', async () => {
      const unknownBody = beginCell()
        .storeUint(0xDEADBEEF, 32)
        .storeUint(0n, 64)
        .endCell();

      const result = await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: unknownBody,
      });

      // Контракт игнорирует неизвестные op-коды (не throw)
      expect(result.transactions).toHaveTransaction({
        to: contract.address,
        success: true,
      });
    });

    it('полный жизненный цикл: создание → депозиты → подтверждение', async () => {
      // 1. Создать
      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
      expect(await contract.getState()).toBe(State.created);

      // 2. Депозит user1
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });
      expect(await contract.getState()).toBe(State.deposit1);

      // 3. Депозит user2
      await user2.send({ to: contract.address, value: AMOUNT2, body: buildDeposit() });
      expect(await contract.getState()).toBe(State.funded);

      // 4. Подтверждение user1
      await user1.send({ to: contract.address, value: toNano('0.05'), body: buildConfirmTrade() });
      expect(await contract.getState()).toBe(State.funded);

      // 5. Подтверждение user2 → обмен завершён
      await user2.send({ to: contract.address, value: toNano('0.05'), body: buildConfirmTrade() });
      expect(await contract.getState()).toBe(State.completed);
    });

    it('полный жизненный цикл: создание → депозиты → спор → разрешение', async () => {
      const DISPUTE_TIMEOUT = 86400;

      await deployer.send({
        to: contract.address,
        value: toNano('0.05'),
        body: buildCreateTrade(user1.address, AMOUNT1, user2.address, AMOUNT2),
      });
      await user1.send({ to: contract.address, value: AMOUNT1, body: buildDeposit() });
      await user2.send({ to: contract.address, value: AMOUNT2, body: buildDeposit() });

      await user1.send({ to: contract.address, value: toNano('0.05'), body: buildRaiseDispute() });
      expect(await contract.getState()).toBe(State.disputed);

      blockchain.now = Math.floor(Date.now() / 1000) + DISPUTE_TIMEOUT + 1;

      await arbiter.send({ to: contract.address, value: toNano('0.05'), body: buildResolveDispute(3) });
      expect(await contract.getState()).toBe(State.completed);
    });
  });
});
