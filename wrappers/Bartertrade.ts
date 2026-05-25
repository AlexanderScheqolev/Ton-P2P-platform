import {
    Address,
    beginCell,
    Cell,
    Contract,
    ContractABI,
    contractAddress,
    ContractProvider,
    Sender,
    SendMode,
    toNano
} from '@ton/core';

export type BartertradeConfig = {
    arbiter: Address;
};

export const Opcodes = {
    create_trade: 0x10000001,
    deposit: 0x10000002,
    confirm_trade: 0x10000003,
    raise_dispute: 0x10000004,
    resolve_dispute: 0x10000005,
    cancel_trade: 0x10000006,
    refund: 0x10000007,
};

export const TradeState = {
    inactive: 0,
    created: 1,
    deposit1: 2,
    deposit2: 3,
    funded: 4,
    disputed: 5,
    completed: 6,
    cancelled: 7,
};

export function bartertradeConfigToCell(config: BartertradeConfig): Cell {
    const users = beginCell()
        .storeAddress(null)
        .storeAddress(null)
        .endCell();

    return beginCell()
        .storeUint(0, 8)                    // state: inactive
        .storeUint(0, 64)                   // amount1
        .storeUint(0, 64)                   // amount2
        .storeUint(0, 64)                   // deposited1
        .storeUint(0, 64)                   // deposited2
        .storeUint(0, 1)                    // user1_confirmed
        .storeUint(0, 1)                    // user2_confirmed
        .storeUint(0, 32)                   // dispute_time
        .storeRef(users)                    // user1, user2
        .storeAddress(config.arbiter)       // arbiter
        .endCell();
}

export class Bartertrade implements Contract {
    abi: ContractABI = { name: 'Bartertrade' };

    constructor(
        readonly address: Address,
        readonly init?: { code: Cell; data: Cell }
    ) {}

    static createFromAddress(address: Address) {
        return new Bartertrade(address);
    }

    static createFromConfig(config: BartertradeConfig, code: Cell, workchain = 0) {
        const data = bartertradeConfigToCell(config);
        const init = { code, data };
        return new Bartertrade(contractAddress(workchain, init), init);
    }

    async sendDeploy(provider: ContractProvider, via: Sender, value: bigint) {
        await provider.internal(via, {
            value,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            body: beginCell().endCell(),
        });
    }

    // 1. Создание сделки обмена
    async sendCreateTrade(
        provider: ContractProvider,
        via: Sender,
        value: bigint,
        opts: {
            user1: Address;
            amount1: bigint;
            user2: Address;
            amount2: bigint;
            queryId?: bigint;
        }
    ) {
        await provider.internal(via, {
            value,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            body: beginCell()
                .storeUint(Opcodes.create_trade, 32)
                .storeUint(opts.queryId ?? 0, 64)
                .storeAddress(opts.user1)
                .storeUint(opts.amount1, 64)
                .storeAddress(opts.user2)
                .storeUint(opts.amount2, 64)
                .endCell(),
        });
    }

    // 2. Внесение депозита (приходит с value)
    async sendDeposit(
        provider: ContractProvider,
        via: Sender,
        value: bigint,
        opts: {
            queryId?: bigint;
        }
    ) {
        await provider.internal(via, {
            value,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            body: beginCell()
                .storeUint(Opcodes.deposit, 32)
                .storeUint(opts.queryId ?? 0, 64)
                .endCell(),
        });
    }

    // 3. Подтверждение обмена
    async sendConfirmTrade(
        provider: ContractProvider,
        via: Sender,
        value: bigint,
        opts: {
            queryId?: bigint;
        }
    ) {
        await provider.internal(via, {
            value,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            body: beginCell()
                .storeUint(Opcodes.confirm_trade, 32)
                .storeUint(opts.queryId ?? 0, 64)
                .endCell(),
        });
    }

    // 4. Инициация спора
    async sendRaiseDispute(
        provider: ContractProvider,
        via: Sender,
        value: bigint,
        opts: {
            queryId?: bigint;
        }
    ) {
        await provider.internal(via, {
            value,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            body: beginCell()
                .storeUint(Opcodes.raise_dispute, 32)
                .storeUint(opts.queryId ?? 0, 64)
                .endCell(),
        });
    }

    // 5. Разрешение спора (арбитр)
    async sendResolveDispute(
        provider: ContractProvider,
        via: Sender,
        value: bigint,
        opts: {
            winner: number; // 1 - user1, 2 - user2, 3 - split
            queryId?: bigint;
        }
    ) {
        await provider.internal(via, {
            value,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            body: beginCell()
                .storeUint(Opcodes.resolve_dispute, 32)
                .storeUint(opts.queryId ?? 0, 64)
                .storeUint(opts.winner, 8)
                .endCell(),
        });
    }

    // 6. Отмена сделки
    async sendCancelTrade(
        provider: ContractProvider,
        via: Sender,
        value: bigint,
        opts: {
            queryId?: bigint;
        }
    ) {
        await provider.internal(via, {
            value,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            body: beginCell()
                .storeUint(Opcodes.cancel_trade, 32)
                .storeUint(opts.queryId ?? 0, 64)
                .endCell(),
        });
    }

    // 7. Возврат депозитов
    async sendRefund(
        provider: ContractProvider,
        via: Sender,
        value: bigint,
        opts: {
            queryId?: bigint;
        }
    ) {
        await provider.internal(via, {
            value,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            body: beginCell()
                .storeUint(Opcodes.refund, 32)
                .storeUint(opts.queryId ?? 0, 64)
                .endCell(),
        });
    }

    // ===== Геттеры =====

    async getState(provider: ContractProvider): Promise<number> {
        const result = await provider.get('get_state', []);
        return result.stack.readNumber();
    }

    async getBalance(provider: ContractProvider): Promise<bigint> {
        const result = await provider.get('get_contract_balance', []);
        return result.stack.readBigNumber();
    }

    async getConfirmations(provider: ContractProvider): Promise<[number, number]> {
        const result = await provider.get('get_confirmations', []);
        const user1Confirmed = result.stack.readNumber();
        const user2Confirmed = result.stack.readNumber();
        return [user1Confirmed, user2Confirmed];
    }

    async getDeposits(provider: ContractProvider): Promise<[bigint, bigint]> {
        const result = await provider.get('get_deposits', []);
        const deposited1 = result.stack.readBigNumber();
        const deposited2 = result.stack.readBigNumber();
        return [deposited1, deposited2];
    }

    async getTradeInfo(provider: ContractProvider) {
        const result = await provider.get('get_trade_info', []);
        const state = result.stack.readNumber();
        const user1 = result.stack.readAddress();
        const user2 = result.stack.readAddress();
        const amount1 = result.stack.readBigNumber();
        const amount2 = result.stack.readBigNumber();
        const deposited1 = result.stack.readBigNumber();
        const deposited2 = result.stack.readBigNumber();
        const user1Confirmed = result.stack.readNumber();
        const user2Confirmed = result.stack.readNumber();
        const disputeTime = result.stack.readNumber();
        const arbiter = result.stack.readAddress();

        return {
            state,
            user1,
            user2,
            amount1,
            amount2,
            deposited1,
            deposited2,
            user1Confirmed,
            user2Confirmed,
            disputeTime,
            arbiter,
        };
    }
}
