import { Address, beginCell, SendMode, toNano } from '@ton/core';
import { Opcodes } from '../wrappers/Bartertrade';
import { NetworkProvider } from '@ton/blueprint';
import * as fs from 'fs';
import * as path from 'path';

const STATE_FILE = path.join(__dirname, '..', 'barter-p2p.testnet.json');

function loadTrade() {
    if (!fs.existsSync(STATE_FILE)) {
        throw new Error('Нет barter-p2p.testnet.json — сначала выполните шаги на кошельке 1 (deploy, create).');
    }
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as {
        contract: string;
        amount2: string;
    };
}

function depositBody() {
    return beginCell().storeUint(Opcodes.deposit, 32).storeUint(0, 64).endCell();
}

function confirmBody() {
    return beginCell().storeUint(Opcodes.confirm_trade, 32).storeUint(0, 64).endCell();
}

/**
 * Действия второго кошелька через ton:// deeplink (Tonkeeper на телефоне).
 * Запуск: npx blueprint run p2pTradeUser2 --testnet --deeplink deposit
 */
export async function run(provider: NetworkProvider, args: string[]) {
    const action = (args[0] ?? 'help').toLowerCase();
    const saved = loadTrade();
    const contract = Address.parse(saved.contract);
    const amount2 = BigInt(saved.amount2);
    const gas = toNano('0.05');
    const sender = provider.sender();

    if (action === 'help') {
        console.log(`
Кошелёк 2 — deeplink для Tonkeeper (testnet)

  npx blueprint run p2pTradeUser2 --testnet --deeplink deposit
  npx blueprint run p2pTradeUser2 --testnet --deeplink confirm

Откройте ton:// ссылку или QR на телефоне с адресом ${saved.contract ? 'контракта' : ''}.
`);
        return;
    }

    if (action === 'deposit') {
        console.log(`Депозит user2: ${Number(amount2) / 1e9} TON`);
        await sender.send({
            to: contract,
            value: amount2,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            bounce: true,
            body: depositBody(),
        });
        console.log('После подтверждения в Tonkeeper — проверьте: p2pTrade status');
        return;
    }

    if (action === 'confirm') {
        console.log('Подтверждение user2...');
        await sender.send({
            to: contract,
            value: gas,
            sendMode: SendMode.PAY_GAS_SEPARATELY,
            bounce: true,
            body: confirmBody(),
        });
        console.log('Готово.');
        return;
    }

    throw new Error(`Команда: deposit | confirm`);
}
