## Installation

```
bash -c "$(curl -sL https://raw.githubusercontent.com/ryosebach/dotfiles/refs/heads/main/etc/install)" [-s init]
```

![setup.gif](https://github.com/ryosebach/dotfiles/blob/images/setup.gif?raw=true)

## Paseo

With Paseo installed and its daemon running, `make paseo` enables plugins and installs the ones in `paseo/plugins/`.
It needs `jq`, and uses the daemon in `PASEO_HOME` when that is set.
