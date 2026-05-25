import { toNano } from '@ton/core';
import { Bartertrade } from '../wrappers/Bartertrade';
import { compile, NetworkProvider } from '@ton/blueprint';

export async function run(provider: NetworkProvider) {
    const sender = provider.sender();
    const arbiter = sender.address;
    if (!arbiter) {
        throw new Error('Deployer wallet address is required to set contract arbiter');
    }

    const bartertrade = provider.open(
        Bartertrade.createFromConfig({ arbiter }, await compile('Bartertrade')),
    );

    await bartertrade.sendDeploy(sender, toNano('0.1'));

    await provider.waitForDeploy(bartertrade.address);

    // run methods on `bartertrade`
}
