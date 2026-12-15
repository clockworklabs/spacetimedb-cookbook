{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-26.11";
    flake-utils.url = "github:numtide/flake-utils";
    spacetimedb.url = "github:krisajenkins/spacetimedb-nix";
    rust-overlay = {
      url = "github:oxalica/rust-overlay";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
      spacetimedb,
      rust-overlay,
    }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs {
          inherit system;
          config.allowUnfree = true;
          overlays = [
            (import ./overlays/pnpm.nix)
            (import rust-overlay)
          ];
        };

        rustToolchain = pkgs.rust-bin.fromRustupToolchainFile ./rust-toolchain.toml;
      in
      {
        packages = { };

        devShells.default =
          with pkgs;
          mkShell {
            buildInputs = [
              # Spacetime
              spacetimedb.packages.${system}.default

              # TypeScript
              nodejs_26
              pnpm
              typescript
              typescript-language-server
              svelte-language-server
              prettier
              esbuild

              # Rust
              rustToolchain
              lldb
              iconv
            ];
          };
      }
    );
}
