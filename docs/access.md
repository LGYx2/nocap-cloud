# Opening the panel

The panel controls your server, so it is not on the internet after an install. Your apps are public
as usual. You choose how you reach the panel:

| Way              | Who can see the sign-in page | Needs                    | Passkeys |
| ---------------- | ---------------------------- | ------------------------ | -------- |
| VPN (default)    | Only devices you add         | The WireGuard app        | No       |
| SSH tunnel       | Only people with SSH access  | SSH access to the server | Yes      |
| Public, on HTTPS | Anyone                       | A domain                 | Yes      |

Browsers only allow passkeys on a domain with HTTPS, or on `localhost`. On the VPN, sign in with
your password and a code from an authenticator app.

The installer ends with the steps for your server. See them again with `sudo nocap guide`.

## VPN, step by step

1. **Run the installer** on the server:

   ```sh
   curl -fsSL https://get.nocapcloud.click | sudo sh
   ```

2. **Open UDP port 51820** in your VPS provider's firewall, if it has one. The installer opens it in
   `ufw`.
3. **Install WireGuard** on your phone or computer, from
   [wireguard.com/install](https://www.wireguard.com/install/).
4. **Add the server to it.** The installer shows two codes, each for one device:
   - Phone: tap **+**, then **Scan from QR code**, and scan the one in the terminal.
   - Computer: pick **Add empty tunnel**, replace what is there with the text from the terminal, and
     save.
5. **Turn the tunnel on** and open the link the installer shows. It starts with
   `http://10.86.0.1:3000` and carries your setup code. The VPN already encrypts everything, so
   `http` is safe here.
6. **Create your account**, then turn on two-factor codes in **Security**.

Only the panel goes through the VPN. The rest of your browsing does not change.

### Devices

```sh
sudo nocap vpn add laptop      # one more device
sudo nocap vpn list            # all of them, and when they last connected
sudo nocap vpn remove phone    # a lost phone: it is out at once
```

## SSH tunnel

This always works, also when the VPN does not. On your computer, run this and leave it open:

```sh
ssh -L 3000:localhost:3000 root@YOUR-SERVER-IP
```

Then open `http://localhost:3000`. To use only this, run `sudo nocap access ssh` on the server.

## Public, over HTTPS

Anyone can then open the sign-in page, so add a passkey or two-factor codes first.

1. In your DNS, add an **A** record from your domain to the server's IP address.
2. Open ports 80 and 443 in your provider's firewall.
3. On the server, run:

   ```sh
   sudo nocap access public panel.example.com
   ```

No domain? `sudo nocap access public auto` uses an address made from your IP, through
[sslip.io](https://sslip.io). It depends on that free service, so use your own domain for anything
that matters.

To choose this during the install:

```sh
curl -fsSL https://get.nocapcloud.click | sudo sh -s -- --domain panel.example.com
```

Back to private: `sudo nocap access vpn`.

## Deploy on push with a private panel

GitHub and GitLab must reach your server to tell it about a push. Open only that part:

```sh
sudo nocap webhooks hooks.example.com   # or: sudo nocap webhooks auto
```

The address answers webhooks and deploy hooks, each checked against its own secret. The sign-in page
stays private. Do this before you connect GitHub. `sudo nocap webhooks off` closes it.

## Something does not work

| What you see                                | What to do                                                       |
| ------------------------------------------- | ---------------------------------------------------------------- |
| WireGuard is on, but the page does not load | Open UDP port 51820 in your provider's firewall                  |
| The installer says WireGuard did not start  | Your VPS type does not support it. Use the SSH tunnel            |
| The setup code is gone                      | `sudo nocap guide` shows the link again until the account exists |
| Lost password, phone or passkey             | `sudo nocap reset-access` on the server                          |
| Certificate warning on your domain          | Check that its A record points to the server, then wait a minute |
