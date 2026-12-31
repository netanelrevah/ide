// The attributes that make a function a webview command, under its own name: the page's JSON arguments are its
// parameters (a parameter's `#[serde(…)]` works as a field's), and `ipc::Commands::collect` finds it by itself.
use proc_macro::TokenStream;
use proc_macro2::TokenStream as Tokens;
use quote::{ToTokens, quote};
use syn::{Attribute, Error, FnArg, Ident, ItemFn, Meta, Pat, Type};

/// A command. Its parameter `caller`, when it has one, is the `Caller`; the page sends the others. A `#[project]` one
/// is checked to be one of the caller's projects before the function runs. `inline` runs it where it's called, before
/// the next one: a terminal's keystrokes keep their order.
#[proc_macro_attribute]
pub fn command(options: TokenStream, function: TokenStream) -> TokenStream {
    let inline = match options.to_string().as_str() {
        "" => false,
        "inline" => true,
        _ => return quote!(compile_error!("a command's only option is `inline`");).into(),
    };
    expand(function, "caller", |declaration| {
        let Declaration {
            name,
            given,
            fields,
            call,
            checks,
            ..
        } = declaration;
        let (add, start, wait) = match (inline, declaration.is_async) {
            (true, _) => (quote!(add_inline), quote!(), quote!()),
            (false, true) => (quote!(add_async), quote!(async move), quote!(.await)),
            (false, false) => (quote!(add), quote!(), quote!()),
        };
        quote! {
            #add(stringify!(#name), |#given, Arguments { #(#fields),* }: Arguments| #start {
                #checks
                #name(#call)#wait.map_err(|error| error.to_string())
            })
        }
    })
}

/// A command that runs the pipeline its function returns, in one of the caller's projects (`ipc::runner::Run`). Its
/// parameter `cwd`, when it has one, is that folder; the page sends the others.
#[proc_macro_attribute]
pub fn call(_: TokenStream, function: TokenStream) -> TokenStream {
    expand(function, "cwd", |declaration| {
        let Declaration {
            name,
            given,
            fields,
            call,
            ..
        } = declaration;
        quote! {
            add(stringify!(#name), |caller, run: crate::ipc::runner::Run<Arguments>| {
                run.start(caller, |#given, Arguments { #(#fields),* }| #name(#call))
            })
        }
    })
}

/// The function as it is, and its registration: `build_addition` gives the `Commands` method called, with its arguments.
fn expand(function: TokenStream, given: &str, build_addition: impl FnOnce(&Declaration) -> Tokens) -> TokenStream {
    let mut function = syn::parse_macro_input!(function as ItemFn);
    let declaration = match Declaration::take(&mut function, given) {
        Ok(declaration) => declaration,
        Err(error) => return error.into_compile_error().into(),
    };
    let addition = build_addition(&declaration);
    let Declaration {
        fields,
        types,
        attributes,
        ..
    } = declaration;
    quote! {
        #function

        ide_core::ipc::inventory::submit! {
            ide_core::ipc::Registration {
                package: env!("CARGO_PKG_NAME"),
                add: |commands| {
                    #[derive(serde::Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Arguments { #(#(#attributes)* #fields: #types),* }
                    commands.#addition
                },
            }
        }
    }
    .into()
}

struct Declaration {
    name: Ident,
    is_async: bool,
    /// The parameter Rust gives, `_` when the function doesn't take it.
    given: Tokens,
    /// The parameters the page sends, their types and their attributes.
    fields: Vec<Ident>,
    types: Vec<Type>,
    attributes: Vec<Vec<Attribute>>,
    /// Every parameter, in the function's order.
    call: Tokens,
    /// Fails for a `#[project]` that isn't the caller's.
    checks: Tokens,
}

impl Declaration {
    /// What a project's folder is called: a parameter with such a name says whether it's checked, so none is forgotten.
    const PROJECT_NAMES: [&str; 3] = ["cwd", "root", "project"];

    /// The parameters' attributes leave the function, which can't have them.
    fn take(function: &mut ItemFn, given: &str) -> syn::Result<Self> {
        let mut declaration = Self {
            name: function.sig.ident.clone(),
            is_async: function.sig.asyncness.is_some(),
            given: quote!(_),
            fields: Vec::new(),
            types: Vec::new(),
            attributes: Vec::new(),
            call: Tokens::new(),
            checks: Tokens::new(),
        };
        for parameter in &mut function.sig.inputs {
            let FnArg::Typed(parameter) = parameter else {
                return Err(Error::new_spanned(parameter, "a command isn't a method"));
            };
            let Pat::Ident(pattern) = &*parameter.pat else {
                return Err(Error::new_spanned(&parameter.pat, "a command's parameter is a name"));
            };
            let name = &pattern.ident;
            declaration.call.extend(quote!(#name,));
            if name == given {
                declaration.given = name.to_token_stream();
                continue;
            }
            let (marks, attributes): (Vec<_>, Vec<_>) = std::mem::take(&mut parameter.attrs)
                .into_iter()
                .partition(|attribute| attribute.path().is_ident("project"));
            match marks.first() {
                None if Self::PROJECT_NAMES.iter().any(|project| name == project) => {
                    let message = "a project's folder is `#[project]`, or `#[project(unchecked)]` when any will do";
                    return Err(Error::new_spanned(name, message));
                }
                None => {}
                Some(mark) if given != "caller" => {
                    return Err(Error::new_spanned(
                        mark,
                        "a call's project is its `cwd`, already checked",
                    ));
                }
                Some(mark) if matches!(mark.meta, Meta::Path(_)) => {
                    declaration.given = quote!(caller);
                    declaration.checks.extend(quote!(caller.check_project(&#name)?;));
                }
                Some(mark) => {
                    let option: Ident = mark.parse_args()?;
                    if option != "unchecked" {
                        return Err(Error::new(option.span(), "a project's only option is `unchecked`"));
                    }
                }
            }
            declaration.fields.push(name.clone());
            declaration.types.push((*parameter.ty).clone());
            declaration.attributes.push(attributes);
        }
        Ok(declaration)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use syn::parse_quote;

    fn read_checks(mut function: ItemFn, given: &str) -> Option<String> {
        let declaration = Declaration::take(&mut function, given).ok()?;
        Some(declaration.checks.to_string().replace(' ', ""))
    }

    #[test]
    fn a_projects_folder_is_checked_unless_it_says_not_and_has_to_say() {
        let checked = read_checks(
            parse_quote!(
                fn read(#[project] root: String, path: String) {}
            ),
            "caller",
        );
        assert_eq!(checked.as_deref(), Some("caller.check_project(&root)?;"));
        let unchecked = read_checks(
            parse_quote!(
                fn read(#[project(unchecked)] root: String) {}
            ),
            "caller",
        );
        assert_eq!(unchecked.as_deref(), Some(""));
        assert_eq!(
            read_checks(
                parse_quote!(
                    fn read(root: String) {}
                ),
                "caller"
            ),
            None
        );
        assert_eq!(
            read_checks(
                parse_quote!(
                    fn read(#[project(other)] root: String) {}
                ),
                "caller"
            ),
            None
        );
    }

    #[test]
    fn a_calls_project_is_only_its_cwd() {
        assert_eq!(
            read_checks(
                parse_quote!(
                    fn read(cwd: &str) {}
                ),
                "cwd"
            )
            .as_deref(),
            Some("")
        );
        assert_eq!(
            read_checks(
                parse_quote!(
                    fn read(#[project] root: String) {}
                ),
                "cwd"
            ),
            None
        );
    }
}
