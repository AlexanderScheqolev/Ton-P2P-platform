import { Address, beginCell, Cell, toNano } from '@ton/core';
import { Bartertrade, Opcodes, TradeState } from '../wrappers/Bartertrade';
import { compile, NetworkProvider } from '@ton/blueprint';
import * as fs from 'fs';
import * as path from 'path';

/** Второй участник обмена (Tonkeeper testnet, без blueprint). */
const USER2_ADDRESS = '0QCTmipN6JcXktiVWW0DFb0HT4uVfqOEwSOYklllePhu2xlI';

const STATE_FILE = path.join(__dirname, '..', 'barter-p2p.testnet.json');

type SavedTrade = {
    contract: string;
    arbiter: string;
    user1: string;
    user2: string;
    amount1: string;
    amount2: string;
};

function saveTrade(data: SavedTrade) {
    fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

function loadTrade(): SavedTrade | null {
    if (!fs.existsSync(STATE_FILE)) {
        return null;
    }
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as SavedTrade;
}

function parseTon(value: string): bigint {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0.01) {
        throw new Error(`Сумма должна быть >= 0.01 TON, получено: ${value}`);
    }
    return toNano(value);
}

function stateName(state: number): string {
    const names: Record<number, string> = {
        [TradeState.inactive]: 'inactive',
        [TradeState.created]: 'created',
        [TradeState.deposit1]: 'deposit1',
        [TradeState.deposit2]: 'deposit2',
        [TradeState.funded]: 'funded',
        [TradeState.disputed]: 'disputed',
        [TradeState.completed]: 'completed',
        [TradeState.cancelled]: 'cancelled',
    };
    return names[state] ?? `unknown(${state})`;
}

function opBody(op: number): Cell {
    return beginCell().storeUint(op, 32).storeUint(0, 64).endCell();
}

function tonDeepLink(address: Address, amount: bigint, body?: Cell) {
    const dest = address.toString({ testOnly: true, urlSafe: true, bounceable: true });
    const bin = body ? '&bin=' + body.toBoc().toString('base64url') : '';
    return `ton://transfer/${dest}?amount=${amount.toString()}${bin}`;
}

function printUser2Links(contract: Address, amount2: bigint, gas: bigint) {
    const depositLinkAmount = amount2 + toNano('0.05');
    const depositLink = tonDeepLink(contract, depositLinkAmount, opBody(Opcodes.deposit));
    const confirmLink = tonDeepLink(contract, gas + toNano('0.02'), opBody(Opcodes.confirm_trade));

    console.log('\n========== Кошелёк 2 (Tonkeeper testnet) — ton:// ссылки ==========');
    console.log('НЕ отправляйте «простой перевод» в Tonkeeper — нужен payload (ссылка ниже).');
    console.log('\n1) Депозит — откройте ссылку на телефоне с кошельком 2:');
    console.log(depositLink);
    console.log(`   На контракт должно дойти >= ${Number(amount2) / 1e9} TON (в ссылке заложен запас на комиссию)\n`);
    console.log('2) Подтверждение — после депозитов обоих:');
    console.log(confirmLink);
    console.log(`   Сумма: ${Number(gas) / 1e9} TON (газ)\n`);
    console.log('Или в терминале:');
    console.log('  npx blueprint run p2pTradeUser2 --testnet --deeplink deposit');
    console.log('  npx blueprint run p2pTradeUser2 --testnet --deeplink confirm');
    console.log('================================================================\n');
}

function printTestnetDemo(user1?: Address) {
    console.log(`
=== Testnet: пробный обмен 0.1 TON ↔ 0.2 TON ===

Кошелёк 1 (вы, Tonkeeper + blueprint):  ${user1?.toString() ?? '<подключите tonconnect>'}
Кошелёк 2:                            ${USER2_ADDRESS}

Шаг 1 — деплой (один раз):
  npx blueprint run p2pTrade --testnet --tonconnect deploy

Шаг 2 — создать сделку:
  npx blueprint run p2pTrade --testnet --tonconnect create 0.1 0.2

Шаг 3 — ваш депозит 0.1 TON:
  npx blueprint run p2pTrade --testnet --tonconnect deposit

Шаг 4 — ссылки для кошелька 2:
  npx blueprint run p2pTrade links

Шаг 5 — ваш confirm:
  npx blueprint run p2pTrade --testnet --tonconnect confirm

Шаг 6 — статус:
  npx blueprint run p2pTrade --testnet --tonconnect status

На testnet получите монеты: https://t.me/testgiver_ton_bot
`);
}

async function openContract(provider: NetworkProvider, address?: string) {
    const saved = loadTrade();
    const addr = address ?? saved?.contract;
    if (!addr) {
        throw new Error('Адрес контракта не найден. Сначала: p2pTrade deploy');
    }
    const contract = provider.open(Bartertrade.createFromAddress(Address.parse(addr)));
    return { contract, saved };
}

export async function run(provider: NetworkProvider, args: string[]) {
    const action = (args[0] ?? 'demo').toLowerCase();
    const gas = toNano('0.05');
    const user2 = Address.parse(USER2_ADDRESS);

    if (action === 'links') {
        const saved = loadTrade();
        if (!saved) {
            throw new Error('Сначала deploy и create. Затем: p2pTrade links');
        }
        printUser2Links(Address.parse(saved.contract), BigInt(saved.amount2), gas);
        return;
    }

    if (action === 'demo' || action === 'help') {
        const sender = provider.sender();
        printTestnetDemo(sender.address ?? undefined);
        if (action === 'help') {
            console.log(`Команды: deploy | create <t1> <t2> | deposit | confirm | status | links | diagnose | refund | cancel`);
        }
        return;
    }

    const sender = provider.sender();
    const user1 = sender.address;
    if (!user1) {
        throw new Error('Подключите кошелёк: npx blueprint run p2pTrade --testnet --tonconnect <команда>');
    }

    if (action === 'deploy') {
        const arbiter = user1;
        const bartertrade = provider.open(
            Bartertrade.createFromConfig({ arbiter }, await compile('Bartertrade')),
        );

        const deployValue = toNano('0.1');
        console.log('Деплой контракта...');
        await bartertrade.sendDeploy(sender, deployValue);
        await provider.waitForDeploy(bartertrade.address);

        saveTrade({
            contract: bartertrade.address.toString(),
            arbiter: arbiter.toString(),
            user1: user1.toString(),
            user2: user2.toString(),
            amount1: '0',
            amount2: '0',
        });

        console.log('Контракт:', bartertrade.address.toString());
        console.log('Арбитр:', arbiter.toString());
        console.log('\nДальше: npx blueprint run p2pTrade --testnet --tonconnect create 1 2');
        return;
    }

    if (action === 'create') {
        const amount1 = parseTon(args[1] ?? '1');
        const amount2 = parseTon(args[2] ?? '2');

        const savedBefore = loadTrade();
        const contractAddress = args[3] ?? savedBefore?.contract;
        if (!contractAddress) {
            throw new Error('Сначала deploy или укажите адрес: create 1 2 <EQ...>');
        }

        const contract = provider.open(Bartertrade.createFromAddress(Address.parse(contractAddress)));

        console.log('Создание сделки...');
        console.log(`  user1 (вы): ${user1.toString()} → ${Number(amount1) / 1e9} TON`);
        console.log(`  user2:      ${user2.toString()} → ${Number(amount2) / 1e9} TON`);

        await contract.sendCreateTrade(sender, gas, {
            user1,
            amount1,
            user2,
            amount2,
        });

        saveTrade({
            contract: contractAddress,
            arbiter: user1.toString(),
            user1: user1.toString(),
            user2: user2.toString(),
            amount1: amount1.toString(),
            amount2: amount2.toString(),
        });

        console.log('Сделка создана. Дальше:');
        console.log('  1) npx blueprint run p2pTrade --testnet --tonconnect deposit');
        console.log('  2) второй кошелёк — instructions');
        return;
    }

    const { contract, saved } = await openContract(provider, args[1]);

    if (action === 'deposit') {
        if (!saved) {
            throw new Error('Нет данных сделки. Выполните create.');
        }
        const amount1 = BigInt(saved.amount1);
        const info = await contract.getTradeInfo();
        if (!info.user1.equals(user1)) {
            console.warn('ВНИМАНИЕ: ваш кошелёк', user1.toString());
            console.warn('  не совпадает с user1 в сделке:', info.user1.toString());
            console.warn('  Пересоздайте сделку: create (после cancel или новый контракт).');
        }

        console.log(`Депозит user1: ${Number(amount1) / 1e9} TON...`);
        await contract.sendDeposit(sender, amount1, {});
        console.log('Готово. Пусть второй кошелёк внесёт депозит: npx blueprint run p2pTrade links');
        return;
    }

    if (action === 'confirm') {
        console.log('Подтверждение user1...');
        await contract.sendConfirmTrade(sender, gas, {});
        console.log('Готово. Второй кошелёк должен тоже вызвать confirm.');
        return;
    }

    if (action === 'refund') {
        console.log('Возврат (refund) из состояния funded...');
        await contract.sendRefund(sender, gas, {});
        console.log('Запрос отправлен.');
        return;
    }

    if (action === 'cancel') {
        console.log('Отмена сделки...');
        await contract.sendCancelTrade(sender, gas, {});
        console.log('Запрос отправлен.');
        return;
    }

    if (action === 'status') {
        const state = await contract.getState();
        const [dep1, dep2] = await contract.getDeposits();
        const [c1, c2] = await contract.getConfirmations();
        const info = await contract.getTradeInfo();

        console.log('\n--- Статус сделки ---');
        console.log('Контракт:', contract.address.toString());
        console.log('Состояние:', stateName(state), `(${state})`);
        console.log('user1:', info.user1.toString());
        console.log('user2:', info.user2.toString());
        console.log('amount1:', Number(info.amount1) / 1e9, 'TON');
        console.log('amount2:', Number(info.amount2) / 1e9, 'TON');
        console.log('deposited1:', Number(dep1) / 1e9, 'TON');
        console.log('deposited2:', Number(dep2) / 1e9, 'TON');
        console.log('confirmed:', c1, c2);
        console.log('arbiter:', info.arbiter.toString());
        return;
    }

    if (action === 'instructions' || action === 'links-user2') {
        if (!saved) {
            throw new Error('Нет данных сделки. Выполните create.');
        }
        printUser2Links(contract.address, BigInt(saved.amount2), gas);
        return;
    }

    if (action === 'diagnose') {
        const state = await contract.getState();
        const [dep1, dep2] = await contract.getDeposits();
        const info = await contract.getTradeInfo();
        const balance = await contract.getBalance();

        console.log('\n=== Диагностика ===');
        console.log('Контракт:', contract.address.toString());
        console.log('Баланс контракта:', Number(balance) / 1e9, 'TON');
        console.log('Состояние:', stateName(state), `(${state})`);
        console.log('user1:', info.user1.toString());
        console.log('user2:', info.user2.toString());
        console.log('Ваш кошелёк:', user1.toString());
        console.log('amount1 / amount2:', Number(info.amount1) / 1e9, '/', Number(info.amount2) / 1e9, 'TON');
        console.log('deposited1 / deposited2:', Number(dep1) / 1e9, '/', Number(dep2) / 1e9, 'TON');

        console.log('\nКоды ошибок при откате (bounce):');
        console.log('  401 — кошелёк не user1 и не user2');
        console.log('  402 — неверное состояние (например deposit после funded)');
        console.log('  406 — сумма меньше требуемой (комиссия съела value)');

        console.log('\nЧто делать:');
        if (state === TradeState.inactive) {
            console.log('  → create, затем deposit');
        } else if (state === TradeState.created || state === TradeState.deposit1 || state === TradeState.deposit2) {
            console.log('  → deposit (через blueprint, не простой перевод)');
            console.log('  → или cancel для возврата');
        } else if (state === TradeState.funded) {
            console.log('  → confirm (оба) или refund (возврат)');
        } else if (state === TradeState.completed || state === TradeState.cancelled) {
            console.log('  → сделка завершена; для новой: deploy с другим arbiter или новый кошелёк');
        }
        return;
    }

    throw new Error(`Неизвестная команда: ${action}. Используйте: demo`);
}
